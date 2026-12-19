import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const targetPluginDir = process.env.AGYMEM_INSTALL_DIR
  ? path.resolve(process.env.AGYMEM_INSTALL_DIR)
  : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-mem');
const nodeExe = process.execPath;

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.mkdirSync(targetPluginDir, { recursive: true });

for (const file of ['plugin.json', 'package.json', 'README.md']) {
  fs.copyFileSync(path.join(repoRoot, file), path.join(targetPluginDir, file));
}

for (const dir of ['assets', 'rules', 'skills', 'dist']) {
  const srcDir = path.join(repoRoot, dir);
  const destDir = path.join(targetPluginDir, dir);
  if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true, force: true });
  }
  copyDirRecursive(srcDir, destDir);
}

const mcpConfig = {
  mcpServers: {
    'agy-mem': {
      command: nodeExe,
      args: [
        '--no-warnings',
        path.join(targetPluginDir, 'dist', 'src', 'mcp', 'server.js'),
      ],
      tools: {
        agymem_boot: { eager: true },
        agymem_remember: { eager: true },
        agymem_recall: { eager: true },
        agymem_get: { eager: true },
        agymem_reflect: { eager: true },
        agymem_learn: { eager: true },
        agymem_checkpoint: { eager: true },
        agymem_codegraph_query: { eager: true },
      },
    },
  },
};

fs.writeFileSync(
  path.join(targetPluginDir, 'mcp_config.json'),
  JSON.stringify(mcpConfig, null, 2) + '\n',
  'utf8',
);

const hooksConfig = {
  'agy-mem-session-start': {
    SessionStart: [
      {
        type: 'command',
        command: `"${nodeExe}" --no-warnings "${path.join(targetPluginDir, 'dist', 'src', 'hooks', 'session-start.js')}"`,
        timeout: 10,
      },
    ],
  },
  'agy-mem-post-tool': {
    PostToolUse: [
      {
        matcher: '',
        hooks: [
          {
            type: 'command',
            command: `"${nodeExe}" --no-warnings "${path.join(targetPluginDir, 'dist', 'src', 'hooks', 'post-tool.js')}"`,
            timeout: 10,
          },
        ],
      },
    ],
  },
  'agy-mem-pre-invocation': {
    PreInvocation: [
      {
        type: 'command',
        command: `"${nodeExe}" --no-warnings "${path.join(targetPluginDir, 'dist', 'src', 'hooks', 'pre-invocation.js')}"`,
        timeout: 10,
      },
    ],
  },
  'agy-mem-stop': {
    Stop: [
      {
        type: 'command',
        command: `"${nodeExe}" --no-warnings "${path.join(targetPluginDir, 'dist', 'src', 'hooks', 'stop.js')}"`,
        timeout: 10,
      },
    ],
  },
};

fs.writeFileSync(
  path.join(targetPluginDir, 'hooks.json'),
  JSON.stringify(hooksConfig, null, 2) + '\n',
  'utf8',
);

if (process.platform === 'win32' && !process.env.AGYMEM_INSTALL_DIR) {
  try {
    const cliEntry = path.join(targetPluginDir, 'dist', 'src', 'bin', 'cli.js');
    const shimPath = path.join(path.dirname(nodeExe), 'agy-mem.cmd');
    const shimBody = `@echo off\r\n"%~dp0node.exe" --no-warnings "${cliEntry}" %*\r\n`;
    fs.writeFileSync(shimPath, shimBody, 'utf8');
    console.log(`Installed CLI shim: ${shimPath}`);
  } catch (err) {
    console.warn(`Could not install CLI shim next to node.exe: ${String(err)}`);
  }
}

console.log(`Installed Agy-mem plugin to: ${targetPluginDir}`);
console.log(`MCP server entrypoint: ${mcpConfig.mcpServers['agy-mem'].args[1]}`);
