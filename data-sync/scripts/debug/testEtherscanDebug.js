/**
 * Etherscan API 调试测试
 */

const axios = require('axios');
require('dotenv').config();

const API_KEY = process.env.ETHERSCAN_API_KEY;

// [FIX 2026-12-08 P1] 密钥缺失时明确报错并退出；不打印密钥长度（长度本身就是情报）。
if (!API_KEY) {
  console.error('未配置 ETHERSCAN_API_KEY 环境变量，无法测试。');
  process.exit(1);
}

async function testAPI() {
  console.log('测试 Etherscan API...');
  console.log('API Key: [REDACTED]\n');
  
  try {
    console.log('请求: module=account, action=balance\n');
    const response = await axios.get('https://api.etherscan.io/api', {
      params: {
        module: 'account', action: 'balance',
        address: '0x742d35Cc6634C0532925a3b844Bc9e7595f8dEee',
        tag: 'latest', apikey: API_KEY,
      },
      timeout: 30000,
    });
    
    console.log('响应状态:', response.status);
    console.log('响应数据:', JSON.stringify(response.data, null, 2));
    
  } catch (error) {
    console.error('❌ 请求失败:', error.message);
    console.error('错误类型:', error.code);
    
    if (error.response) {
      console.error('状态码:', error.response.status);
      console.error('响应头:', JSON.stringify(error.response.headers, null, 2));
      console.error('响应体:', error.response.data);
    }
    
    if (error.request) {
      console.error('请求已发送但未收到响应');
    }
  }
}

testAPI();
