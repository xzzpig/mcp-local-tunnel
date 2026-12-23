import {z} from 'zod';

export const AuthConfigSchema = z.object({
	issuer: z.url(),
	clientId: z.string().min(1).optional(),
	clientSecret: z.string().optional(),
	scopes: z.array(z.string()).optional(),
	userClaim: z.string().optional(),
});

const secretValue = z.string().transform((input) => input.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, key: string) => {
	const value = process.env[key];
	if (!value) {
		throw new Error(`Missing environment variable: ${key}`);
	}

	return value;
}));
const token = secretValue.pipe(z.string().min(32).regex(/^[A-Za-z0-9._~+/-]+=*$/));
export const routeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}(?:_[A-Za-z0-9.-]+)*$/).max(63);
const policy = z.array(z.string().regex(/^(?:\*|[\w.-]+)\/(?:\*|[\w.-]+)\/(?:\*|[\w.-]+)$/));

const ServerEntrySchema = z.object({
	command: z.array(z.string()).optional(),
	url: z.url().optional(),
	headers: z.record(z.string(), secretValue).optional(),
	env: z.record(z.string(), z.string()).optional(),
});

export const RelayConfigSchema = z.object({
	mode: z.literal('relay'),
	auth: AuthConfigSchema.optional(),
	agents: z.record(routeId, z.strictObject({token})).optional(),
	clients: z.record(routeId, z.strictObject({token, allow: policy})).optional(),
	toolAliases: z.record(z.string().regex(/^[\w.-]+\/[\w.-]+\/[\w.-]+$/), z.string().regex(/^[\w.-]{1,128}$/)).optional(),
	oidcAccess: z.record(z.string(), policy).optional(),
	port: z.number().int().positive().optional(),
	host: z.string().optional(),
	issuerUrl: z.url().optional(),
	secret: z.string().optional(),
	/**
	 * Hosted client redirect URIs trusted without a confirmation step (loopback and native app URIs always are).
	 * Defaults to well-known hosted client callbacks (Claude, ChatGPT, Cursor; see `src/redirect-uri.ts`); setting this replaces the defaults. A trailing `*` matches any suffix.
	 */
	allowedRedirectUris: z.array(z.string()).optional(),
});

export const AgentConfigSchema = z.object({
	mode: z.literal('agent'),
	relay: z.string().min(1),
	name: z.string().optional(),
	runtime: z.enum(['standalone', 'stub']).optional(),
	auth: z.strictObject({type: z.literal('token'), token}).optional(),
	servers: z.record(z.string(), ServerEntrySchema),
});

export const ConfigSchema = z.discriminatedUnion('mode', [RelayConfigSchema, AgentConfigSchema]).superRefine((config, ctx) => {
	const error = (message: string) => {
		ctx.addIssue({code: 'custom', message});
	};

	if (config.mode === 'agent') {
		if (config.auth && (!routeId.safeParse(config.name).success || config.runtime === 'stub')) {
			error('Token agents require a valid name and standalone runtime');
		}

		for (const [id, entry] of Object.entries(config.servers)) {
			if (config.auth && (Boolean(entry.command?.[0]) === Boolean(entry.url) || (entry.command && entry.url))) {
				error('Each token agent server requires exactly one command or URL');
			}

			if (config.auth && !routeId.safeParse(id).success) {
				error('Invalid server ID');
			}

			if (entry.headers && (!entry.url || entry.command)) {
				error('Headers require an HTTP server');
			}
		}

		return;
	}

	const agents = Object.values(config.agents ?? {});
	const clients = Object.values(config.clients ?? {});
	if (!config.auth && (!agents.length || !clients.length)) {
		error('Configure OIDC or both agents and clients');
	}

	if (config.oidcAccess && !config.auth) {
		error('oidcAccess requires OIDC');
	}

	const tokens = [...agents, ...clients].map((item) => item.token);
	if (new Set(tokens).size !== tokens.length) {
		error('Each agent and client requires a unique token');
	}
});

export type AuthConfig = z.infer<typeof AuthConfigSchema>;
export type ServerEntry = z.infer<typeof ServerEntrySchema>;
export type RelayConfig = z.infer<typeof RelayConfigSchema>;
export type AgentConfig = z.infer<typeof AgentConfigSchema>;
export type Config = z.infer<typeof ConfigSchema>;

/** Message sent over the WebSocket between relay and agent. */
export type WsMessage =
	| {type: 'tools'; tools: ToolDef[]}
	| {type: 'request'; id: string; method: string; params: unknown}
	| {type: 'response'; id: string; result: unknown}
	| {type: 'error'; id: string; message: string}
	| {type: 'restart'};

export const toolListSchema = z.array(z.object({
	name: z.string().min(1),
	description: z.string().optional(),
	inputSchema: z.record(z.string(), z.unknown()),
	annotations: z.record(z.string(), z.unknown()).optional(),
}));
export type ToolDef = z.infer<typeof toolListSchema>[number];
