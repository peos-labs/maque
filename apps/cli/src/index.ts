#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);

if (
  args.length === 0 ||
  (args.length === 1 && (args[0] === '--help' || args[0] === '-h'))
) {
  process.stdout.write(
    `Maque（麻雀）— 开发骨架\n\nUsage: maque [options]\n\nOptions:\n  -h, --help     显示帮助\n  -v, --version  显示软件版本\n\n工程管理命令尚未实现。\n`,
  );
} else if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { version: string };
  process.stdout.write(`${manifest.version}\n`);
} else {
  process.stderr.write(
    `不支持的命令或参数：${args.join(' ')}\n请运行 maque --help 查看可用选项。\n`,
  );
  process.exitCode = 2;
}
