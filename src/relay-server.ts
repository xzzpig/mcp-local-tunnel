import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js';
import type {OAuthClientInformationFull} from '@modelcontextprotocol/sdk/shared/auth.js';
import type {AuthorizationParams} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import {mcpAuthRouter, getOAuthProtectedResourceMetadataUrl} from '@modelcontextprotocol/sdk/server/auth/router.js';
import {requireBearerAuth} from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import express from 'express';
import {WebSocketServer} from 'ws';
import type {Server as HttpServer} from 'node:http';
import type {TunnelOAuthProvider} from './oauth-provider.js';
import type {OidcClient} from './oidc-client.js';
import type {ConnectionManager} from './connection-manager.js';
import type {RelayConfig} from './types.js';
import {createRelayMcpServer} from './relay-mcp-server.js';
import {renderErrorPage, renderRedirectConfirmPage} from './pages.js';
import {createGatewayServer, gatewayId, matchesToken} from './gateway.js';
import {checkRedirectUri} from './redirect-uri.js';

const getString = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined;

const mountOAuth = (
	app: express.Express,
	config: RelayConfig,
	provider: TunnelOAuthProvider,
	oidcClient: OidcClient,
) => {
	const getBaseUrl = () => config.issuerUrl ?? `http://localhost:${config.port ?? 3000}`;
	const issuerUrl = new URL(getBaseUrl());
	const mcpUrl = new URL('/mcp', issuerUrl);

	// Custom /authorize handler — accepts any client_id and redirect_uri
	app.all('/authorize', (req, res) => {
		const params = req.method === 'POST' ? req.body as Record<string, unknown> : req.query;

		const clientId = getString(params.client_id);
		const redirectUri = getString(params.redirect_uri);
		const codeChallenge = getString(params.code_challenge);
		const codeChallengeMethod = getString(params.code_challenge_method);
		const scope = getString(params.scope);
		const state = getString(params.state);

		if (!clientId || !redirectUri || !codeChallenge) {
			res.status(400).json({error: 'invalid_request', error_description: 'Missing client_id, redirect_uri, or code_challenge'});
			return;
		}

		if (codeChallengeMethod && codeChallengeMethod !== 'S256') {
			res.status(400).json({error: 'invalid_request', error_description: 'code_challenge_method must be S256'});
			return;
		}

		if (checkRedirectUri(redirectUri, config.allowedRedirectUris) === 'invalid') {
			res.status(400).json({error: 'invalid_request', error_description: 'Invalid redirect_uri'});
			return;
		}

		const client = {client_id: clientId, redirect_uris: [redirectUri]} as OAuthClientInformationFull;
		const authParams: AuthorizationParams = {
			scopes: scope ? scope.split(' ') : [],
			redirectUri,
			codeChallenge,
		};
		if (state) {
			authParams.state = state;
		}

		void provider.authorize(client, authParams, res).catch((err: unknown) => {
			console.error('Authorize error:', err);
			if (!res.headersSent) {
				res.status(500).json({error: 'server_error'});
			}
		});
	});

	// OAuth routes (discovery, token, register, revoke)
	const noRateLimit = {rateLimit: false as const};
	app.use(mcpAuthRouter({
		provider,
		issuerUrl,
		baseUrl: issuerUrl,
		resourceServerUrl: mcpUrl,
		tokenOptions: noRateLimit,
		authorizationOptions: noRateLimit,
		clientRegistrationOptions: noRateLimit,
		revocationOptions: noRateLimit,
	}));

	// OIDC callback
	app.get('/callback', async (req, res) => {
		try {
			const code = getString(req.query.code);
			const sealedState = getString(req.query.state);

			if (!code || !sealedState) {
				res.status(400).type('html').send(renderErrorPage('Missing code or state parameter.'));
				return;
			}

			const pending = provider.unsealState(sealedState);
			if (!pending) {
				res.status(400).type('html').send(renderErrorPage('Invalid or expired authorization session.'));
				return;
			}

			const callbackUrl = `${getBaseUrl()}/callback`;
			const {userId} = await oidcClient.exchangeCode(code, callbackUrl, pending.upstreamCodeVerifier);

			const {redirectUrl} = provider.completeAuthorization(pending, userId);
			// The redirect_uri is attacker-controllable (see redirect-uri.ts), so name it before handing over the code
			if (checkRedirectUri(pending.redirectUri, config.allowedRedirectUris) === 'needs_consent') {
				res.set('X-Frame-Options', 'DENY');
				res.set('Content-Security-Policy', 'frame-ancestors \'none\'');
				res.type('html').send(renderRedirectConfirmPage(redirectUrl, new URL(pending.redirectUri).host));
				return;
			}

			res.redirect(redirectUrl);
		} catch (err) {
			console.error('Callback error:', err);
			res.status(500).type('html').send(renderErrorPage('Authentication failed.'));
		}
	});

	return requireBearerAuth({
		verifier: provider,
		resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
	});
};

export const createRelayApp = (
	config: RelayConfig,
	provider: TunnelOAuthProvider | undefined,
	oidcClient: OidcClient | undefined,
	connectionManager: ConnectionManager,
): {app: express.Express; attachWebSocket: (server: HttpServer) => void} => {
	const app = express();
	const bearerAuth = provider && oidcClient && mountOAuth(app, config, provider, oidcClient);
	const clients = Object.values(config.clients ?? {});
	const routes = ['/mcp', '/mcp/:device', '/mcp/:device/:service'];
	app.all(routes, (req, res, next) => {
		const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
		const client = token && clients.find((item) => matchesToken(item.token, token));
		if (client) {
			res.locals.allow = client.allow;
			next();
		} else if (bearerAuth) {
			bearerAuth(req, res, next);
		} else {
			res.set('WWW-Authenticate', 'Bearer').sendStatus(401);
		}
	}, async (req, res) => {
		const userId = getString(req.auth?.extra?.userId);
		const {device, service} = req.params as {device?: string; service?: string};
		const allow = res.locals.allow as string[] | undefined
			?? (userId && config.oidcAccess && Object.hasOwn(config.oidcAccess, userId) ? config.oidcAccess[userId] : undefined);
		const server = allow
			? createGatewayServer(connectionManager, {device, service}, allow, config.toolAliases)
			: userId && userId !== gatewayId && !device ? createRelayMcpServer(connectionManager, userId) : undefined;
		if (!server) {
			res.sendStatus(403);
			return;
		}

		const transport = new StreamableHTTPServerTransport({
			enableJsonResponse: true,
		});

		res.once('close', () => {
			void server.close();
		});
		await server.connect(transport as unknown as Transport);

		await transport.handleRequest(req, res);
	});

	// WebSocket upgrade handler for agent connections
	const attachWebSocket = (httpServer: HttpServer) => {
		const wss = new WebSocketServer({noServer: true});

		httpServer.on('upgrade', async (req, socket, head) => {
			try {
				const url = new URL(req.url ?? '/', 'http://localhost');
				if (url.pathname !== '/ws') {
					socket.destroy();
					return;
				}

				const header = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
				const name = url.searchParams.get('name') ?? 'default';
				const agent = config.agents && Object.hasOwn(config.agents, name) ? config.agents[name] : undefined;
				let userId: string | undefined;
				if (agent && header && matchesToken(agent.token, header)) {
					userId = gatewayId;
				} else if (provider) {
					// Older OAuth agents used query parameters.
					const token = header ?? url.searchParams.get('token');
					if (token) {
						const info = await provider.verifyAccessToken(token);
						const identity = getString(info.extra?.userId);
						if (identity !== gatewayId) {
							userId = identity;
						}
					}
				}

				const owner = userId;
				if (owner) {
					wss.handleUpgrade(req, socket, head, (ws) => {
						connectionManager.addConnection(ws, owner, name);
					});
					return;
				}
			} catch {
				// Do not log credentials.
			}

			socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
		});
	};

	return {app, attachWebSocket};
};
