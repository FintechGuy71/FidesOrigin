#!/usr/bin/env node

/**
 * Etherscan API 重试管理器
 * 设置和管理重试任务
 *
 * [FIX 2026-12-09 P2] 三处修复：
 *   1) 命令注入：原实现用 `echo "${newCrontab}" | crontab -` 写 crontab。
 *      crontab -l 读回的既有内容被插进双引号，$() / 反引号 / \" 会被 shell 先求值，
 *      等于以 cron 属主（文档部署里是 root）的权限执行任意命令。
 *      现改为 execFile('crontab', ['-']) + stdin，全程不经 shell。
 *   2) 静默改写 root crontab：原实现「任何非 status 参数」都会安装任务，
 *      没有 --dry-run、没有确认、没有 diff。现改为显式子命令
 *      （--status / --install / --remove），未知参数打印用法并以非 0 退出，
 *      且 --install / --remove 写入前必须先打印 crontab diff。
 *   3) 路径错误：原实现指向 scripts/retryEtherscan.sh 与 scripts/testEtherscanSimple.js，
 *      实际文件在 scripts/debug/ 下 —— 每小时重试任务必然 MODULE_NOT_FOUND，
 *      文档里写的「每小时自动重试」自愈机制从未生效过。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const util = require('util');
const execFilePromise = util.promisify(execFile);

const APP_ROOT = '/root/.openclaw/workspace/fidesorigin-demo/data-sync';
const RETRY_MARKER = path.join(APP_ROOT, 'logs', 'etherscan_retry_active');
const LOG_FILE = path.join(APP_ROOT, 'logs', 'etherscan_retry.log');
const CRON_COMMENT = 'ETHERSCAN_RETRY';
const RETRY_SCRIPT = path.join(APP_ROOT, 'scripts', 'debug', 'retryEtherscan.sh');
const PROBE_SCRIPT = path.join(APP_ROOT, 'scripts', 'debug', 'testEtherscanSimple.js');

function usage() {
  console.log([
    '用法: node manageRetry.js <command>',
    '',
    '  --status    查看重试状态（只读，不改 crontab）',
    '  --install   安装/更新每小时重试任务（写入前打印 crontab diff）',
    '  --remove    移除重试任务（写入前打印 crontab diff）',
    '',
    '不带参数或未知参数不再默认安装 —— 此前任何未知参数都会静默改写 root 的 crontab。'
  ].join('\n'));
}

function fail(error) {
  console.error('❌ 失败:', error && error.message ? error.message : error);
  process.exit(1);
}

/**
 * 读当前 crontab。
 * 用户没有 crontab 时 crontab(1) 以非 0 退出并在 stderr 打印 "no crontab for <user>"，
 * 这是正常状态（等价于空 crontab），不能当错误抛。
 */
async function readCrontab() {
  try {
    const { stdout } = await execFilePromise('crontab', ['-l'], { encoding: 'utf8' });
    return stdout;
  } catch (error) {
    const stderr = String(error.stderr || '');
    // 只认「用户没有 crontab」这一种正常状态。
    // [FIX 2026-12-09 P2] 此前还接受裸 `error.code === 1` —— crontab(1) 的其它
    //   exit 1 情形（权限 / 环境异常等）会被误当成空 crontab，随后 --install 写入的
    //   crontab 就只剩新任务，**静默清空用户既有的全部 cron 任务**。
    if (/no crontab/i.test(stderr)) return '';
    throw error;
  }
}

/**
 * 写 crontab —— 内容经 stdin 传入，不经 shell、不做任何插值。
 */
async function writeCrontab(content) {
  await new Promise((resolve, reject) => {
    const child = execFile('crontab', ['-'], { encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error('crontab 写入失败: ' + error.message + (stderr ? ' — ' + stderr : '')));
        return;
      }
      resolve();
    });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdin.end(content);
  });
}

/**
 * 打印 crontab 变更预览（写入前必须可见）。
 */
function printDiff(before, after) {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  console.log('\n📋 crontab 变更预览:');
  let changed = 0;
  for (const line of afterLines) {
    if (!beforeSet.has(line)) { console.log('   + ' + line); changed++; }
  }
  for (const line of beforeLines) {
    if (!afterSet.has(line)) { console.log('   - ' + line); changed++; }
  }
  if (changed === 0) console.log('   （无变更）');
  console.log('');
}

async function installRetry() {
  console.log('🔧 设置 Etherscan API 持续重试...\n');

  const now = new Date();
  const tomorrow6AM = new Date(now);
  tomorrow6AM.setDate(tomorrow6AM.getDate() + 1);
  tomorrow6AM.setHours(6, 0, 0, 0);

  const endTimestamp = Math.floor(tomorrow6AM.getTime() / 1000);

  console.log(`当前时间: ${now.toLocaleString('zh-CN')}`);
  console.log(`重试截止时间: ${tomorrow6AM.toLocaleString('zh-CN')}`);
  console.log(`时间戳: ${endTimestamp}\n`);

  // 写入标记文件
  fs.mkdirSync(path.dirname(RETRY_MARKER), { recursive: true });
  fs.writeFileSync(RETRY_MARKER, endTimestamp.toString());

  const cronJob = `0 * * * * ${RETRY_SCRIPT} # ${CRON_COMMENT}`;
  const current = await readCrontab();
  const kept = current.split('\n').filter(line => !line.includes(CRON_COMMENT));
  const next = (kept.join('\n').replace(/\n+$/, '') + '\n' + cronJob + '\n').replace(/^\n+/, '');

  printDiff(current, next);
  await writeCrontab(next);

  console.log('✅ Cron 任务已写入:');
  console.log(`   命令: ${cronJob}\n`);

  console.log('🚀 立即运行首次探测...\n');
  try {
    const { stdout, stderr } = await execFilePromise(
      process.execPath,
      [PROBE_SCRIPT],
      { cwd: APP_ROOT, encoding: 'utf8' }
    );
    console.log('探测输出:', stdout);
    if (stderr) console.error('探测错误:', stderr);
  } catch (e) {
    console.log('首次探测失败（预期内），将继续按小时重试\n');
  }

  console.log('╔════════════════════════════════════════╗');
  console.log('║        重试机制已激活                  ║');
  console.log('╚════════════════════════════════════════╝\n');

  console.log('📋 重试计划:');
  console.log('   • 频率: 每小时一次');
  console.log(`   • 截止: 明天 ${tomorrow6AM.getHours()}:00`);
  console.log(`   • 日志: ${LOG_FILE}`);
  console.log('   • 状态: 运行中\n');
}

async function removeRetry() {
  const current = await readCrontab();
  if (!current.includes(CRON_COMMENT)) {
    console.log('⏸️  没有找到重试任务，无需移除');
    return;
  }
  const next = current.split('\n').filter(line => !line.includes(CRON_COMMENT)).join('\n');
  printDiff(current, next);
  await writeCrontab(next);
  console.log('✅ 重试任务已移除');
}

async function checkStatus() {
  console.log('📊 检查重试状态...\n');

  if (fs.existsSync(RETRY_MARKER)) {
    const endTime = parseInt(fs.readFileSync(RETRY_MARKER, 'utf8'));
    const now = Math.floor(Date.now() / 1000);
    const remaining = endTime - now;

    if (remaining > 0) {
      const hours = Math.floor(remaining / 3600);
      const minutes = Math.floor((remaining % 3600) / 60);
      console.log(`⏰ 重试进行中，剩余时间: ${hours}小时${minutes}分钟`);
    } else {
      console.log('⏰ 重试时间已结束');
    }
  } else {
    console.log('⏸️  重试未启动');
  }

  if (fs.existsSync(LOG_FILE)) {
    const stats = fs.statSync(LOG_FILE);
    console.log(`📝 日志文件: ${(stats.size / 1024).toFixed(1)} KB`);

    // [FIX 2026-12-09 P2] 原实现是 exec(`tail -10 "${logFile}"`) —— 走 shell。
    //   路径此处是常量、不可注入，但统一改为 execFile 以彻底去掉 shell 依赖。
    try {
      const { stdout } = await execFilePromise('tail', ['-10', LOG_FILE], { encoding: 'utf8' });
      console.log('\n📄 最近日志:');
      console.log(stdout);
    } catch (e) {
      console.error('读取日志尾部失败:', e.message);
    }
  }
}

// ============ 入口：显式子命令，未知参数 fail-closed ============
const command = process.argv[2];

if (command === '--status' || command === 'status') {
  checkStatus().catch(fail);
} else if (command === '--install' || command === 'install') {
  installRetry().catch(fail);
} else if (command === '--remove' || command === 'remove') {
  removeRetry().catch(fail);
} else if (command === undefined || command === '--help' || command === '-h') {
  usage();
} else {
  console.error(`❌ 未知命令: ${command}\n`);
  usage();
  process.exit(1);
}
