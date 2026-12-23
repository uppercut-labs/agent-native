#!/usr/bin/env node
// Starts the local server with a credential from this computer's own secret store. Every client
// config names this launcher, so no config file, plugin or command line holds a key.
//
// Config, by default ~/.config/notes/launcher.json, or the path in NOTES_LAUNCHER_CONFIG:
//   { "server": ["node", "/path/to/src/stdio.mjs"],
//     "env": { "NOTES_USER": "ana" },
//     "credential": { "env": "NOTES_API_KEY",
//                     "command": ["security", "find-generic-password", "-s", "notes", "-w"] } }
// `credential` is optional. Its command prints the secret on stdout: the macOS Keychain, `pass` or
// a vault's own CLI. Stdout belongs to the protocol, so the launcher reports problems on stderr.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function stop(message, code) {
  process.stderr.write(`notes launcher: ${message}\n`);
  process.exit(code);
}

const path = process.env.NOTES_LAUNCHER_CONFIG ?? join(homedir(), '.config/notes/launcher.json');
let config;
try {
  config = JSON.parse(readFileSync(path, 'utf8'));
} catch (error) {
  stop(`cannot read ${path}: ${error.message}`, 2);
}
const { server, credential, env = {} } = config;
if (!Array.isArray(server) || server.length === 0) stop('server must be a command array', 2);

const childEnv = { ...process.env, ...env };
if (credential !== undefined) {
  let secret = '';
  try {
    const [command, ...args] = credential.command;
    secret = execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    stop('the credential command failed; its output is not shown', 3);
  }
  if (secret === '') stop('the credential command printed nothing', 3);
  childEnv[credential.env] = secret;
}

const [command, ...args] = server;
const child = spawn(command, args, { env: childEnv, stdio: 'inherit' });
child.on('error', (error) => stop(`cannot start ${command}: ${error.message}`, 4));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 1));
