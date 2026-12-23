#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {startAgent} from './agent.js';
import {loadConfig} from './config.js';
import {startRelay} from './relay.js';
import {startDaemon} from './daemon.js';
import {startStubServer} from './stub-server.js';
import {resolveConfigIdentifier} from './ipc-path.js';

const main = async () => {
	const isDaemonProcess = process.argv.includes('--internal-daemon-process-do-not-use-directly');
	const {values, positionals} = parseArgs({
		options: {config: {type: 'string'}, 'internal-daemon-process-do-not-use-directly': {type: 'boolean'}},
		allowPositionals: true,
	});
	if (values.config) {
		process.env.MCP_LOCAL_TUNNEL_CONFIG = values.config;
	}

	const config = loadConfig();
	if (positionals.length && (positionals.length !== 1 || positionals[0] !== config.mode)) {
		throw new Error('Expected command to match configuration mode (agent or relay)');
	}

	if (config.mode === 'relay') {
		startRelay(config);
	} else if (config.auth || config.runtime === 'standalone' || positionals[0] === 'agent') {
		const agent = await startAgent(config);
		const shutdown = () => {
			void agent.stop().then(() => process.exit(0));
		};

		process.once('SIGINT', shutdown);
		process.once('SIGTERM', shutdown);
	} else if (isDaemonProcess) {
		await startDaemon(config, resolveConfigIdentifier());
	} else {
		await startStubServer(config, resolveConfigIdentifier());
	}
};

main().catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
