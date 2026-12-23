// Saves and reads a note through the launcher over stdio, then through the hosted server over HTTP.
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startConnector } from './server.mjs';

const file = (name) => fileURLToPath(new URL(name, import.meta.url));

async function tour(label, transport) {
  const client = new Client({ name: 'notes-demo', version: '1.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const saved = await client.callTool({
      name: 'create_note',
      arguments: { title: 'Groceries', body: 'Lemons and rice' },
    });
    const { notes } = (await client.callTool({ name: 'list_notes', arguments: {} }))
      .structuredContent.result;
    if (notes[0]?.id !== saved.structuredContent.result.id) throw new Error('The note is missing.');
    console.log(`${label}: ${tools.map((tool) => tool.name).join(', ')}`);
    console.log(`${label}: saved "${notes[0].title}" as ${notes[0].id}`);
  } finally {
    await client.close();
  }
}

await tour(
  'stdio',
  new StdioClientTransport({
    command: process.execPath,
    args: [file('../launcher/launch.mjs')],
    env: { NOTES_LAUNCHER_CONFIG: file('../launcher/launcher.example.json') },
    cwd: file('..'),
  }),
);

const server = await startConnector();
try {
  await tour(
    'http',
    new StreamableHTTPClientTransport(new URL('/mcp', server.origin), {
      requestInit: { headers: { authorization: 'Bearer ana-token' } },
    }),
  );
} finally {
  await server.close();
}
