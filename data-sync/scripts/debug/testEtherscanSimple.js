/**
 * Etherscan API 简单测试
 */

const axios = require('axios');
require('dotenv').config();

const API_KEY = process.env.ETHERSCAN_API_KEY;

// [FIX 2026-12-08 P1] 密钥缺失时明确报错并退出（此前 API_KEY.slice 抛 TypeError，
//   诊断脚本在【最需要它的时候】正好崩掉）；
//   同时不再打印任何密钥片段（前 4 位 + 后 4 位会把密钥空间砍掉一大半）。
if (!API_KEY) {
  console.error('未配置 ETHERSCAN_API_KEY 环境变量，无法测试。');
  process.exit(1);
}

async function testAPI() {
  console.log('测试 Etherscan API...');
  console.log('API Key: [REDACTED]\n');
  
  try {
    const response = await axios.get('https://api.etherscan.io/api', {
      params: {
        module: 'account',
        action: 'balance',
        address: '0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee',
        tag: 'latest',
        apikey: API_KEY,
      },
      timeout: 30000,
    });
    
    console.log('响应状态:', response.status);
    console.log('响应数据:', JSON.stringify(response.data, null, 2));
    
    if (response.data.status === '1') {
      console.log('\n✅ API Key 有效！');
    } else {
      console.log('\n❌ API 返回错误:', response.data.message);
      console.log('   可能原因: API Key未激活或已过期');
    }
    
  } catch (error) {
    console.error('❌ 请求失败:', error.message);
    if (error.response) {
      console.error('状态码:', error.response.status);
      console.error('响应:', error.response.data);
    }
  }
}

testAPI();
