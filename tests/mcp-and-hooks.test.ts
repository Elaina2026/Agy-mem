import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.resolve(__dirname, '..');

function runMcpSession(
  requests: Array<Record<string, unknown>>,
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const serverPath = path.join(distRoot, 'src', 'mcp', 'server.js');
    const child = spawn(process.execPath, ['--no-warnings', serverPath], {
      cwd: opts?.cwd,
      env: opts?.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses: Array<Record<string, unknown>> = [];
    let buf = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (line.trim()) {
          responses.push(JSON.parse(line) as Record<string, unknown>);
        }
      }
    });

    let stderr = '';
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`MCP server timed out after 15000ms: ${stderr}`));
    }, 15_000);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`MCP server exited ${code}: ${stderr}`));
      } else {
        resolve(responses);
      }
    });

    for (const req of requests) {
      child.stdin.write(JSON.stringify(req) + '\n');
    }
    child.stdin.end();
  });
}

test('MCP stdio server exposes all 13 agymem_* tools and executes end-to-end', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-mcp-test-'));
  fs.writeFileSync(path.join(ws, 'app.ts'), 'export function bootApp() { return 1; }\n', 'utf8');

  try {
    const responses = await runMcpSession([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'agymem_remember',
          arguments: {
            workspace: ws,
            title: 'Core invariant',
            type: 'pin',
            body: 'Always keep Agy-mem zero-dependency.',
            files: ['app.ts'],
            symbols: ['bootApp'],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'agymem_codegraph_index', arguments: { workspace: ws } },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'agymem_codegraph_query', arguments: { workspace: ws, target: 'app.ts' } },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'agymem_checkpoint',
          arguments: {
            workspace: ws,
            goal: 'Ship Agy-mem',
            current_state: 'MCP verified',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'agymem_boot', arguments: { workspace: ws } },
      },
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'agymem_status', arguments: { workspace: ws } },
      },
    ]);

    const listResp = responses.find((r) => r.id === 2) as { result: { tools: Array<{ name: string }> } };
    const expectedTools = [
      'agymem_boot',
      'agymem_remember',
      'agymem_recall',
      'agymem_reflect',
      'agymem_learn',
      'agymem_get',
      'agymem_checkpoint',
      'agymem_forget',
      'agymem_consolidate',
      'agymem_codegraph_index',
      'agymem_codegraph_query',
      'agymem_vault_sync',
      'agymem_status',
    ];
    assert.equal(listResp.result.tools.length, expectedTools.length);
    for (const toolName of expectedTools) {
      assert.ok(listResp.result.tools.some((t) => t.name === toolName), `Missing tool ${toolName}`);
    }

    const queryResp = responses.find((r) => r.id === 5) as {
      result: { content: Array<{ text: string }> };
    };
    const queryParsed = JSON.parse(queryResp.result.content[0].text) as {
      fusedMemories: Array<{ title: string }>;
    };
    assert.equal(queryParsed.fusedMemories.length, 1);
    assert.equal(queryParsed.fusedMemories[0].title, 'Core invariant');

    const bootResp = responses.find((r) => r.id === 7) as {
      result: { content: Array<{ text: string }> };
    };
    assert.match(bootResp.result.content[0].text, /Core invariant/);
    assert.match(bootResp.result.content[0].text, /Ship Agy-mem/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('Lifecycle hooks (SessionStart, PostToolUse, Stop) follow Antigravity camelCase contract', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-hooks-test-'));
  const pluginDataTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-pd-test-'));
  fs.writeFileSync(path.join(ws, 'index.ts'), 'export const x = 42;\n', 'utf8');
  const hookEnv = { ...process.env, PLUGIN_DATA: pluginDataTmp };

  try {
    const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
    const postToolJs = path.join(distRoot, 'src', 'hooks', 'post-tool.js');
    const stopJs = path.join(distRoot, 'src', 'hooks', 'stop.js');

    const startOut = execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [ws], conversationId: 'conv-1' }),
      env: hookEnv,
      encoding: 'utf8',
    });
    const startParsed = JSON.parse(startOut) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    assert.ok(startParsed.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('Agy-mem Briefing'));
    assert.ok(startParsed.injectSteps?.[0]?.systemMessage?.systemMessage?.includes(`Workspace: ${path.resolve(ws)}`));

    const postOut = execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'conv-1',
        toolCall: { name: 'write_file', args: { Path: path.join(ws, 'index.ts') } },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(postOut), {});

    const stopOut = execFileSync(process.execPath, ['--no-warnings', stopJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'conv-1',
        terminationReason: 'NO_TOOL_CALL',
      }),
      env: hookEnv,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(stopOut), {});

    const today = new Date().toISOString().slice(0, 10);
    const sessionFile = path.join(ws, '.agy-mem', 'vault', '01-Sessions', `${today}-session.md`);
    assert.ok(fs.existsSync(sessionFile), 'Stop hook should flush events into 01-Sessions daily log');
    const logContent = fs.readFileSync(sessionFile, 'utf8');
    assert.match(logContent, /write_file: index\.ts/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pluginDataTmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});

test('MCP server resolves workspace from last-workspace.json or errors when inside PLUGIN_ROOT', async () => {
  const fakePluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-proot-'));
  const fakePluginData = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-pdata-'));
  const targetWs = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-target-ws-'));

  try {
    // (a) With last-workspace.json present
    fs.writeFileSync(
      path.join(fakePluginData, 'last-workspace.json'),
      JSON.stringify({ workspace: targetWs }),
      'utf8',
    );
    const okRes = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'agymem_status', arguments: {} } },
      ],
      {
        cwd: fakePluginRoot,
        env: { ...process.env, PLUGIN_ROOT: fakePluginRoot, PLUGIN_DATA: fakePluginData },
      },
    );
    const statusCall = okRes.find((r) => r.id === 2) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.ok(!statusCall.result.isError);
    const parsedStatus = JSON.parse(statusCall.result.content[0].text) as { workspace: string };
    assert.equal(path.resolve(parsedStatus.workspace), path.resolve(targetWs));

    // (b) Without last-workspace.json and cwd inside PLUGIN_ROOT -> error mentioning workspace
    fs.rmSync(path.join(fakePluginData, 'last-workspace.json'));
    const errRes = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'agymem_status', arguments: {} } },
      ],
      {
        cwd: fakePluginRoot,
        env: { ...process.env, PLUGIN_ROOT: fakePluginRoot, PLUGIN_DATA: fakePluginData },
      },
    );
    const errCall = errRes.find((r) => r.id === 2) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(errCall.result.isError, true);
    assert.match(errCall.result.content[0].text, /workspace/);
  } finally {
    fs.rmSync(fakePluginRoot, { recursive: true, force: true });
    fs.rmSync(fakePluginData, { recursive: true, force: true });
    fs.rmSync(targetWs, { recursive: true, force: true });
  }
});

test('PostToolUse handles file:// URI, write_to_file, and TargetFile', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-uri-test-'));
  const pluginDataTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-pd-uri-'));
  const targetFile = path.join(ws, 'mod.ts');
  fs.writeFileSync(targetFile, 'export const a = 1;\n', 'utf8');
  const hookEnv = { ...process.env, PLUGIN_DATA: pluginDataTmp };

  try {
    const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
    const postToolJs = path.join(distRoot, 'src', 'hooks', 'post-tool.js');
    const fileUri = pathToFileURL(ws).href;

    execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [fileUri], conversationId: 'conv-uri' }),
      env: hookEnv,
      encoding: 'utf8',
    });

    const postOut = execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [fileUri],
        conversationId: 'conv-uri',
        toolCall: { name: 'write_to_file', args: { TargetFile: targetFile } },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(postOut), {});

    const db = new DatabaseSync(path.join(ws, '.agy-mem', 'index.sqlite'));
    try {
      const rows = db
        .prepare("SELECT event_type, file_path FROM events WHERE event_type = 'file_edit'")
        .all() as Array<{ event_type: string; file_path: string }>;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].file_path, 'mod.ts');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pluginDataTmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});
