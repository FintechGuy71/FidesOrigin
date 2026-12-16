# Etherscan API Key 申请指南

## 申请链接
https://etherscan.io/apis

---

## 快速申请步骤（2分钟完成）

### 步骤1: 注册Etherscan账户
1. 访问 https://etherscan.io/register
2. 填写邮箱、用户名、密码
3. 验证邮箱

### 步骤2: 创建API Key
1. 登录后访问 https://etherscan.io/myapikey
2. 点击 "Create API Key"
3. 输入App名称（例如：FidesOrigin）
4. 复制生成的API Key

---

## 配置API Key

编辑 `.env` 文件，添加：

```bash
ETHERSCAN_API_KEY="你的api_key"
```

---

## API Key权限说明

免费版包含：
- ✅ 账户交易历史查询
- ✅ 合约ABI获取
- ✅ 合约源码验证
- ✅ 合约创建者信息
- ✅ 5 calls/second 频率限制
- ✅ 每日100,000次调用限额

---

## 测试API Key

```bash
node scripts/checkStatus.js
```

显示 `etherscan  已配置密钥` 代表本地配置符合适配器的基本要求。此命令不验证远程权限或服务健康。

---

## 与现有系统的集成

Etherscan适配器会自动：
1. 获取已知风险合约信息
2. 分析账户交易历史
3. 识别合约创建者
4. 标记高风险地址

---

## 备选数据源

OFAC SDN 官方名单和开源社区数据可以独立导入。实际覆盖以当次抓取及校验结果为准。[Chainalysis](CHAINALYSIS_API_GUIDE.md) 需要单独授权，缺少密钥时不会把本地候选地址记为该供应商的命中。
