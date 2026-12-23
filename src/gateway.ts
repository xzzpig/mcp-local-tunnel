/* eslint-disable @typescript-eslint/no-deprecated -- Forward the original JSON Schemas. */
import {timingSafeEqual} from 'node:crypto';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import type {ConnectionManager} from './connection-manager.js';
import {routeId, type ToolDef} from './types.js';

// Reserved for token-bound devices. OAuth identities cannot register here.
export const gatewayId = 'urn:mcp-local-tunnel:static';

export const matchesToken = (expected: string, actual: string): boolean => {
	const left = Buffer.from(expected);
	const right = Buffer.from(actual);
	return left.length === right.length && timingSafeEqual(left, right);
};

type Route = {device?: string | undefined; service?: string | undefined};
type Entry = {device: string; method: string; tool: ToolDef};

export const createGatewayServer = (manager: ConnectionManager, route: Route, allow: string[], aliases: Record<string, string> = {}): Server | undefined => {
	const rules = allow.map((rule) => rule.split('/'));
	const permits = (...parts: string[]) => rules.some((rule) =>
		parts.every((part, index) => rule[index] === '*' || rule[index] === part));
	if (route.device && !(route.service ? permits(route.device, route.service) : permits(route.device))) {
		return undefined;
	}

	const catalog = () => {
		const entries = new Map<string, Entry>();
		for (const {name: device, tools} of manager.getConnectionsForUser(gatewayId)) {
			if (route.device && route.device !== device) {
				continue;
			}

			for (const tool of tools) {
				// Keep the upstream server__tool wire format. Only split once.
				const split = tool.name.indexOf('__');
				const service = tool.name.slice(0, split);
				const local = tool.name.slice(split + 2);
				if (split < 1 || !routeId.safeParse(service).success || !/^[\w.-]+$/.test(local)
					|| (route.service && route.service !== service) || !permits(device, service, local)) {
					continue;
				}

				const alias = aliases[`${device}/${service}/${local}`] ?? local;
				const scoped = route.service ? alias : `${service}__${alias}`;
				const name = route.device ? scoped : `${device}__${scoped}`;
				if (name.length > 128) {
					continue;
				}

				if (entries.has(name)) {
					throw new Error('Duplicate tool name');
				}

				entries.set(name, {device, method: tool.name, tool: {...tool, name}});
			}
		}

		return entries;
	};

	const server = new Server({name: 'mcp-local-tunnel', version: '1.0.0'}, {capabilities: {tools: {}}});
	server.setRequestHandler(ListToolsRequestSchema, () => ({tools: [...catalog().values()].map((entry) => entry.tool)}));
	server.setRequestHandler(CallToolRequestSchema, async ({params}) => {
		const entry = catalog().get(params.name);
		if (!entry) {
			return {isError: true, content: [{type: 'text', text: 'Unknown or unauthorized tool'}]};
		}

		const result = await manager.sendRequest(gatewayId, entry.device, entry.method, params.arguments ?? {});
		return result as {content: unknown[]};
	});
	return server;
};
