// 公开只读接口共用一个函数入口；原始 URL、限流与响应契约保持不变。
// Vercel Hobby 每个部署最多 12 个函数：api/ 下仅保留动态入口，实现放在 lib/。
const { sendError } = require('../../_lib/utils');

const handlers = {
  intelligence: require('../../../lib/public/intelligence'),
  stats: require('../../../lib/public/stats'),
  'risk-check': require('../../../lib/public/risk-check'),
  'risk-observation': require('../../../lib/public/risk-check'),
  'onchain-profiles': require('../../../lib/public/onchain-profiles'),
};

module.exports = async function publicHandler(req, res) {
  const action = req.query && req.query.action;
  if (typeof action !== 'string' || !Object.hasOwn(handlers, action)) {
    return sendError(res, 404, 'NOT_FOUND', 'Unknown public action');
  }
  return handlers[action](req, res);
};
