import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import express from 'express';
import WebSocket from 'ws';
import {test, expect} from 'vitest';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js';
import {createRelayApp} from './relay-server.js';
import {startAgent} from './agent.js';
import {ConnectionManager} from './connection-manager.js';
import {loadConfig} from './config.js';
import {gatewayId} from './gateway.js';

const deviceToken = 'd'.repeat(40);
const clientToken = 'c'.repeat(40);
const relay = {
	mode: 'relay' as const,
	agents: {win: {token: deviceToken}, other: {token: 'o'.repeat(40)}},
	toolAliases: {'win/cua/screen__shot': 'capture'},
	clients: {pi: {token: clientToken, allow: ['win/cua/screen__shot']}},
};

test('requires separate agent and client keys and explicit grants', () => {
	const key = 'MISSING_TEST_TOKEN';
	const placeholder = `\${${key}}`;
	expect(loadConfig(JSON.stringify(relay))).toEqual(relay);
	expect(() => loadConfig(JSON.stringify({...relay, agents: {win: {token: clientToken}}}))).toThrow();
	expect(() => loadConfig(JSON.stringify({...relay, clients: {pi: {token: clientToken}}}))).toThrow();
	expect(() => loadConfig(JSON.stringify({...relay, agents: {win: {token: placeholder}}}))).toThrow();
});

test('token relay proxies authorized tools at all three scopes', async ({onTestFinished}) => {
	const manager = new ConnectionManager();
	const {app, attachWebSocket} = createRelayApp(relay, undefined, undefined, manager);
	const listener = app.listen(0, '127.0.0.1');
	attachWebSocket(listener);
	await once(listener, 'listening');
	const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
	onTestFinished(() => {
		listener.close();
	});

	const upstream = express();
	const calls: string[] = [];
	upstream.all('/mcp', async (req, res) => {
		if (req.headers.authorization !== 'Bearer local-only') {
			res.sendStatus(403);
			return;
		}

		const server = new McpServer({name: 'fixture', version: '1'});
		for (const name of ['screen__shot', 'click']) {
			server.registerTool(name, {}, () => {
				calls.push(name);
				return {content: [{type: 'text', text: name}]};
			});
		}

		const transport = new StreamableHTTPServerTransport({enableJsonResponse: true});
		await server.connect(transport as unknown as Transport);
		await transport.handleRequest(req, res);
	});
	const local = upstream.listen(0, '127.0.0.1');
	await once(local, 'listening');
	onTestFinished(() => {
		local.close();
	});

	const url = `http://127.0.0.1:${(local.address() as AddressInfo).port}/mcp`;
	const agent = await startAgent({
		mode: 'agent', relay: base, name: 'win', auth: {type: 'token', token: deviceToken},
		servers: {cua: {url, headers: {Authorization: 'Bearer local-only'}}},
	});
	onTestFinished(async () => agent.stop());
	await expect.poll(() => manager.getConnectionsForUser(gatewayId)[0]?.tools.length).toBe(2);

	const request = async (path: string, name?: string, key = clientToken) => fetch(`${base}/mcp${path}`, {
		method: 'POST',
		headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'},
		body: JSON.stringify({
			jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: name ? {name, arguments: {}} : {},
		}),
	});
	const result = async (path: string, name?: string) => {
		const response = await request(path, name);
		expect(response.status).toBe(200);
		const body = await response.json() as {result: {tools: {name: string}[]; content: {text: string}[]; isError?: boolean}};
		return body.result;
	};

	expect((await request('', undefined, deviceToken)).status).toBe(401);
	expect((await request('/other')).status).toBe(403);
	expect((await request('/win/private')).status).toBe(403);
	expect((await result('')).tools.map((t) => t.name)).toEqual(['win__cua__capture']);
	const other = await startAgent({
		mode: 'agent', relay: base, name: 'other', auth: {type: 'token', token: relay.agents.other.token},
		servers: {cua: {url, headers: {Authorization: 'Bearer local-only'}}},
	});
	onTestFinished(async () => other.stop());
	await expect.poll(() => manager.getConnectionsForUser(gatewayId)[1]?.tools.length).toBe(2);
	expect((await result('')).tools.map((t) => t.name)).toEqual(['win__cua__capture']);
	expect((await result('', 'other__cua__screen__shot')).isError).toBe(true);
	expect((await result('/win')).tools.map((t) => t.name)).toEqual(['cua__capture']);
	expect((await result('/win/cua')).tools.map((t) => t.name)).toEqual(['capture']);
	expect((await result('/win/cua', 'click')).isError).toBe(true);
	expect((await result('', 'restart')).isError).toBe(true);
	expect((await result('/win/cua', 'capture')).content[0]?.text).toBe('screen__shot');
	expect(calls).toEqual(['screen__shot']);

	const rejected = async (name: string, key: string) => {
		const ws = new WebSocket(`${base}/ws?name=${name}`, {headers: {Authorization: `Bearer ${key}`}});
		const [err] = await once(ws, 'error') as [Error];
		expect(err.message).toContain('401');
	};

	await rejected('other', deviceToken);
	await rejected('win', clientToken);
});
