const https = require('https');
const http = require('http');
const { execSync, execFileSync } = require('child_process');

// [AUDIT FIX 2026-09-24] 原文件硬编码两个真实 Etherscan API Key（已泄露，应立即轮换）。
// 改为从环境变量 ETHERSCAN_API_KEYS 读取（逗号分隔），不再把密钥写进代码。
const API_KEYS = (process.env.ETHERSCAN_API_KEYS || process.env.ETHERSCAN_API_KEY || '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

if (API_KEYS.length === 0) {
  console.error('未配置 ETHERSCAN_API_KEYS / ETHERSCAN_API_KEY 环境变量，无法测试。');
  process.exit(1);
}

const ETHERSCAN_HOST = 'api.etherscan.io';

/**
 * 脱敏：把任何 apikey=xxx / Token xxx 片段替换掉，避免密钥进入日志。
 */
function redactSecrets(text) {
  return String(text || '')
    .replace(/apikey=[^&\s"']+/gi, 'apikey=[REDACTED]')
    .replace(/([?&]apikey=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(Token\s+)[A-Za-z0-9]{16,}/g, '$1[REDACTED]');
}

console.log('═══════════════════════════════════════════════');
console.log('      Etherscan API 详细诊断测试 v2.0');
console.log('═══════════════════════════════════════════════\n');

// 1. 基础网络连通性测试
console.log('【测试1】基础网络连通性');
console.log('─────────────────────────────────');

try {
  const pingResult = execSync('ping -c 3 api.etherscan.io 2>&1 || echo "ping失败"', { encoding: 'utf8', timeout: 15000 });
  console.log('Ping 结果:', pingResult.includes('0 received') ? '❌ 无法ping通' : '✅ 可以ping通');
  console.log(pingResult);
} catch (e) {
  console.log('❌ Ping 测试失败:', e.message);
}

// 2. DNS解析测试
console.log('\n【测试2】DNS解析测试');
console.log('─────────────────────────────────');
try {
  const dnsResult = execSync('nslookup api.etherscan.io 2>&1 || echo "nslookup失败"', { encoding: 'utf8' });
  console.log(dnsResult);
} catch (e) {
  console.log('❌ DNS测试失败:', e.message);
}

// 3. curl 连通性 / TLS 校验测试（【不带 API Key】）
//
// [FIX 2026-12-08 P1] 原实现是：
//   curl -v -k --max-time 30 "https://api.etherscan.io/api?...&apikey=${API_KEYS[0]}" 2>&1
// 三个问题：
//   1) -v 会把完整请求行（含 apikey=）打到 stderr，而 2>&1 又把它折进被打印的输出 →
//      真实 API Key 落到 stdout / CI 日志；
//   2) -k 关闭 TLS 证书校验（中间人可以截获密钥）；
//   3) 密钥被拼进 shell 命令行 → 出现在 ps / 进程列表 / shell 历史里。
// 现在：这一支只做【不带密钥】的连通性与 TLS 校验检查（-k 绝不出现）；
// 带密钥的真实请求由下面的 Node https 分支完成（密钥只出现在请求路径里，不进命令行、不打印）。
console.log('\n【测试3】curl 连通性 / TLS 校验测试（不带 API Key）');
console.log('─────────────────────────────────');
try {
  const curlResult = execFileSync(
    'curl',
    ['--silent', '--show-error', '--max-time', '30', '--head', 'https://api.etherscan.io/api'],
    { encoding: 'utf8', timeout: 35000 }
  );
  console.log('✅ curl TLS 连通正常（证书校验已开启）');
  console.log(redactSecrets(curlResult).substring(0, 1000));
} catch (e) {
  console.log('❌ curl测试失败:', e.message);
}

// 4. 使用 Node.js https 模块测试
function testWithNode(key, index) {
  return new Promise((resolve) => {
    console.log(`\n【测试4.${index + 1}】Node.js HTTPS 测试 - Key ${index + 1}`);
    console.log('─────────────────────────────────');
    
    const url = `/api?module=account&action=balance&address=0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee&tag=latest&apikey=${key}`;
    
    const options = {
      hostname: ETHERSCAN_HOST,
      port: 443,
      path: url,
      method: 'GET',
      timeout: 30000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Node.js Etherscan-Test)',
        'Accept': 'application/json'
      }
    };

    const startTime = Date.now();
    
    const req = https.request(options, (res) => {
      const duration = Date.now() - startTime;
      console.log(`  状态码: ${res.statusCode}`);
      console.log(`  响应时间: ${duration}ms`);
      console.log(`  响应头:`, JSON.stringify(res.headers, null, 2).substring(0, 500));
      
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        console.log(`  响应体长度: ${data.length} 字符`);
        console.log(`  响应内容: ${data.substring(0, 500)}`);
        
        try {
          const json = JSON.parse(data);
          console.log(`  ✅ JSON解析成功: ${json.message || json.result}`);
          resolve({ success: true, duration });
        } catch (e) {
          console.log(`  ⚠️ 非JSON响应: ${e.message}`);
          resolve({ success: false, error: 'Invalid JSON', duration });
        }
      });
    });

    req.on('timeout', () => {
      console.log(`  ❌ 请求超时 (30秒)`);
      req.destroy();
      resolve({ success: false, error: 'Timeout' });
    });

    req.on('error', (e) => {
      console.log(`  ❌ 请求错误: ${e.code} - ${e.message}`);
      resolve({ success: false, error: e.code, message: e.message });
    });

    // [FIX 2026-12-08 P1] 不再打印任何密钥片段（哪怕是前 10 位）
    console.log(`  发送请求到: https://${ETHERSCAN_HOST}${url.split('?')[0]}?…(apikey 已脱敏)`);
    req.end();
  });
}

// 5. 测试 HTTP (非HTTPS)
function testHttp(key) {
  return new Promise((resolve) => {
    console.log(`\n【测试5】HTTP (非加密) 测试`);
    console.log('─────────────────────────────────');
    
    // Etherscan 不支持 HTTP，但测试一下重定向行为
    const options = {
      hostname: ETHERSCAN_HOST,
      port: 80,
      path: `/api?module=account&action=balance&address=0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee&tag=latest&apikey=${key}`,
      method: 'GET',
      timeout: 10000
    };

    const req = http.request(options, (res) => {
      console.log(`  状态码: ${res.statusCode} (${res.statusMessage})`);
      console.log(`  Location: ${res.headers.location || '无重定向'}`);
      resolve({ success: res.statusCode === 301 || res.statusCode === 302 });
    });

    req.on('error', (e) => {
      console.log(`  ❌ HTTP错误: ${e.message}`);
      resolve({ success: false, error: e.message });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ success: false, error: 'Timeout' });
    });

    req.end();
  });
}

// 6. 代理测试函数
function testWithProxy(key, proxyUrl) {
  return new Promise((resolve) => {
    console.log(`\n【测试6】通过代理测试: ${proxyUrl}`);
    console.log('─────────────────────────────────');
    
    const url = new URL(proxyUrl);
    const options = {
      hostname: url.hostname,
      port: url.port || 80,
      path: `https://api.etherscan.io/api?module=account&action=balance&address=0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee&tag=latest&apikey=${key}`,
      method: 'GET',
      timeout: 15000,
      headers: {
        'Host': 'api.etherscan.io'
      }
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        console.log(`  状态码: ${res.statusCode}`);
        console.log(`  响应: ${data.substring(0, 300)}`);
        resolve({ success: res.statusCode === 200 });
      });
    });

    req.on('error', (e) => {
      console.log(`  ❌ 代理错误: ${e.message}`);
      resolve({ success: false });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ success: false, error: 'Timeout' });
    });

    req.end();
  });
}

// 执行所有测试
async function runTests() {
  console.log('\n═══════════════════════════════════════════════\n');
  
  const results = [];
  
  for (let i = 0; i < API_KEYS.length; i++) {
    const result = await testWithNode(API_KEYS[i], i);
    results.push(result);
  }
  
  await testHttp(API_KEYS[0]);
  
  console.log('\n═══════════════════════════════════════════════');
  console.log('              测试结果汇总');
  console.log('═══════════════════════════════════════════════');
  results.forEach((r, i) => {
    console.log(`Key ${i + 1}: ${r.success ? '✅ 成功' : '❌ 失败'} (${r.error || r.duration + 'ms'})`);
  });
  
  // 诊断建议
  console.log('\n═══════════════════════════════════════════════');
  console.log('              诊断分析');
  console.log('═══════════════════════════════════════════════');
  
  const allFailed = results.every(r => !r.success);
  if (allFailed) {
    console.log('\n🚨 所有Key都连接失败，问题排查:');
    console.log('   1. 如果错误是 "ETIMEDOUT" 或 "ECONNREFUSED"');
    console.log('      → 服务器网络被限制，无法访问Etherscan');
    console.log('   2. 如果错误是 "UNABLE_TO_VERIFY_LEAF_SIGNATURE"');
    console.log('      → SSL证书链不完整，请配置正确 CA；禁止关闭 TLS 证书校验');
    console.log('   3. 如果错误是 "ENOTFOUND"');
    console.log('      → DNS解析失败');
    console.log('\n💡 解决方案:');
    console.log('   - 方案1: 配置HTTP/HTTPS代理');
    console.log('   - 方案2: 在能访问Etherscan的机器上部署');
    console.log('   - 方案3: 使用第三方节点服务 (Alchemy/Infura)');
  }
}

// [FIX 2026-12-09 P2] 入口失败必须以非 0 退出码结束（此前 .catch(console.error) → exit 0）
runTests().catch((error) => {
  console.error('❌ Etherscan 详细测试失败:', error);
  process.exit(1);
});
