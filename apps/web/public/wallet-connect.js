/** Read-only wallet checks. Request network changes only on an explicit click. */
(function () {
  'use strict';

  const WC_I18N = {
    'zh-cn': {
      noWallet: '未检测到钱包。请安装 MetaMask 或其他 Web3 钱包。',
      connectFirst: '请先连接钱包账户。',
      switchSepolia: '该钱包查询仅支持 Sepolia 测试网，请先在钱包中切换网络。',
      switchAction: '切换至 Sepolia',
      connRejected: '连接已拒绝',
      connFailed: '连接失败',
      checking: '查询中…',
      sanctioned: '已制裁',
      unknown: '暂无链上评级',
      permitted: '合约快检允许',
      changed: '账户或网络已变更，请重新连接。',
      declined: '未通过合约快速检查',
      riskScore: '风险评分',
      profileScore: '档案评分',
      sanctionedLabel: '制裁名单',
      yes: '是', no: '否', na: '无记录',
      lastUpdated: '最近更新',
      queryFailed: '查询失败',
    },
    'zh-tw': {
      noWallet: '未偵測到錢包。請安裝 MetaMask 或其他 Web3 錢包。',
      connectFirst: '請先連接錢包帳戶。',
      switchSepolia: '此錢包查詢僅支援 Sepolia 測試網，請先在錢包中切換網路。',
      switchAction: '切換至 Sepolia',
      connRejected: '連接已拒絕',
      connFailed: '連接失敗',
      checking: '查詢中…',
      sanctioned: '已制裁',
      unknown: '暫無鏈上評級',
      permitted: '合約快檢允許',
      changed: '帳戶或網路已變更，請重新連接。',
      declined: '未通過合約快速檢查',
      riskScore: '風險評分',
      profileScore: '檔案評分',
      sanctionedLabel: '制裁名單',
      yes: '是', no: '否', na: '無記錄',
      lastUpdated: '最近更新',
      queryFailed: '查詢失敗',
    },
    'ja': {
      noWallet: 'ウォレットが検出されません。MetaMask などの Web3 ウォレットをインストールしてください。',
      connectFirst: '先にウォレットアカウントを接続してください。',
      switchSepolia: '照会は Sepolia テストネットのみ対応しています。ウォレットでネットワークを切り替えてください。',
      switchAction: 'Sepolia に切り替える',
      connRejected: '接続が拒否されました',
      connFailed: '接続に失敗しました',
      checking: '確認中…',
      sanctioned: '制裁対象',
      unknown: 'オンチェーン評価なし',
      permitted: 'コントラクトの簡易チェックで許可',
      changed: 'アカウントまたはネットワークが変更されました。再接続してください。',
      declined: 'コントラクトの簡易チェックで不許可',
      riskScore: 'リスクスコア',
      profileScore: 'プロファイルスコア',
      sanctionedLabel: '制裁リスト',
      yes: 'はい', no: 'いいえ', na: '記録なし',
      lastUpdated: '最終更新',
      queryFailed: 'クエリ失敗',
    }
  };
  const WC_EN = {
    noWallet: 'No wallet detected. Please install MetaMask or another Web3 wallet.',
    connectFirst: 'Please connect a wallet account.',
    switchSepolia: 'Wallet checks are available only on the Sepolia testnet. Switch networks in your wallet to continue.',
    switchAction: 'Switch to Sepolia',
    connRejected: 'Connection rejected',
    connFailed: 'Connection failed',
    checking: 'Checking…',
    sanctioned: 'SANCTIONED',
    unknown: 'No on-chain rating',
    permitted: 'Contract quick check allowed',
    changed: 'Account or network changed. Reconnect to check again.',
    declined: 'Contract check declined',
    riskScore: 'Risk Score',
    profileScore: 'Profile Score',
    sanctionedLabel: 'Sanctioned',
    yes: 'Yes', no: 'No', na: 'N/A',
    lastUpdated: 'Last Updated',
    queryFailed: 'Query Failed',
  };
  function t(key) {
    const language = (document.documentElement.lang || 'en').toLowerCase();
    const dict = WC_I18N[language] || WC_EN;
    return dict[key] || WC_EN[key] || key;
  }

  const ABI = [
    'function quickCheckAddress(address) view returns (bool, uint256)',
    'function getRiskProfile(address) view returns (uint256, bool, uint256)',
  ];

  let address = '';
  let revision = 0;
  let connecting = false;
  let wallet = null;

  const element = id => document.getElementById(id);
  const text = (id, value) => {
    const node = element(id);
    if (node) node.textContent = value;
  };
  const display = (id, visible) => {
    const node = element(id);
    if (node) node.style.display = visible ? 'flex' : 'none';
  };

  function syncButtons() {
    for (const prefix of ['', 'mobile-']) {
      const button = element(prefix + 'wallet-btn');
      if (button) {
        button.disabled = connecting;
        button.style.display = address ? 'none' : '';
      }
      display(prefix + 'wallet-connected', Boolean(address));
      text(prefix + 'wallet-address', address ? address.slice(0, 6) + '…' + address.slice(-4) : '');
    }
  }

  function message(value, action) {
    display('compliance-panel', true);
    display('compliance-result', false);
    text('wallet-status', value);
    if (action) element('wallet-status')?.append(document.createElement('br'), action);
    const panel = element('compliance-panel');
    if (panel) {
      panel.focus({ preventScroll: true });
      // The focused action must stay under the pointer between press and release.
      panel.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }

  function promptNetwork() {
    const action = document.createElement('button');
    action.type = 'button';
    action.id = 'wallet-switch-sepolia';
    action.className = 'fio-btn fio-btn-primary';
    action.textContent = t('switchAction');
    message(t('switchSepolia'), action);
  }

  async function loadEthers() {
    if (window.ethers) return window.ethers;
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/ethers.umd.min.js';
      script.async = true;
      script.onload = () => resolve(window.ethers);
      script.onerror = () => reject(new Error('Failed to load ethers.js'));
      document.head.appendChild(script);
    });
  }

  function disconnect() {
    revision++;
    wallet?.removeListener?.('accountsChanged', onChange);
    wallet?.removeListener?.('chainChanged', onChange);
    wallet?.removeListener?.('disconnect', onChange);
    wallet = null;
    address = '';
    connecting = false;
    syncButtons();
    text('wallet-status', '');
    text('compliance-status', '');
    text('compliance-details', '');
    display('compliance-result', false);
    display('compliance-panel', false);
  }

  function onChange() {
    disconnect();
    if (element('compliance-panel')) message(t('changed'));
  }

  function row(label, value) {
    const item = document.createElement('div');
    item.className = 'compliance-row';
    for (const content of [label, value]) {
      const span = document.createElement('span');
      span.textContent = content;
      item.appendChild(span);
    }
    return item;
  }

  function renderCheck([allowed, riskScore], [profileScore, sanctioned, timestamp]) {
    const score = Number(riskScore);
    const updated = Number(timestamp);
    // This read returns a decision and two scores. It does not return a risk tier.
    const verdict = sanctioned ? 'sanctioned' : !allowed ? 'declined' : !updated ? 'unknown' : 'permitted';
    const tone = sanctioned || !allowed ? 'danger' : 'warning';
    const badge = document.createElement('span');
    badge.className = 'status-badge status-' + tone;
    badge.textContent = t(verdict);
    text('wallet-status', '');
    element('compliance-status').replaceChildren(badge);
    element('compliance-details').replaceChildren(
      row(t('riskScore'), String(score)),
      row(t('profileScore'), updated ? String(profileScore) : t('na')),
      row(t('sanctionedLabel'), sanctioned ? t('yes') : t('no')),
      row(t('lastUpdated'), updated ? new Date(updated * 1000).toLocaleDateString() : t('na')),
    );
    display('compliance-result', true);
  }

  async function connect(switchNetwork) {
    const panel = element('compliance-panel');
    if (connecting || !panel) return;
    const chainId = Number(panel.dataset.chainId);
    if (!Number.isSafeInteger(chainId) || chainId <= 0) return message(t('queryFailed'));
    const eth = window.ethereum || window.web3?.currentProvider;
    if (!eth?.request) return message(t('noWallet'));

    const active = ++revision;
    const stale = () => active !== revision || panel !== element('compliance-panel');
    connecting = true;
    syncButtons();
    message(t('checking'));
    try {
      if (switchNetwork) {
        try {
          await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + chainId.toString(16) }] });
        } catch {
          if (!stale()) promptNetwork();
          return;
        }
      }
      const network = await eth.request({ method: 'eth_chainId' });
      if (stale()) return;
      if (Number(network) !== chainId) return promptNetwork();
      const accounts = await eth.request({ method: 'eth_requestAccounts' });
      if (stale()) return;
      if (!accounts?.length) return message(t('connectFirst'));

      wallet = eth;
      wallet.on?.('accountsChanged', onChange);
      wallet.on?.('chainChanged', onChange);
      wallet.on?.('disconnect', onChange);
      const ethers = await loadEthers();
      if (stale()) return;
      const provider = new ethers.BrowserProvider(eth);
      const chain = await provider.getNetwork();
      if (stale()) return;
      if (Number(chain.chainId) !== chainId) {
        disconnect();
        return promptNetwork();
      }

      const contract = new ethers.Contract(panel.dataset.contract, ABI, provider);
      address = accounts[0];
      const [check, profile] = await Promise.all([
        contract.quickCheckAddress(address),
        contract.getRiskProfile(address),
      ]);
      if (!stale()) renderCheck(check, profile);
    } catch (error) {
      if (stale()) return;
      const reason = error?.code === 4001 ? 'connRejected' : wallet ? 'queryFailed' : 'connFailed';
      disconnect();
      message(t(reason));
    } finally {
      if (active === revision) {
        connecting = false;
        syncButtons();
      }
    }
  }

  // The mobile dialog is mounted on demand and recreated each time it opens.
  document.addEventListener('click', event => {
    const button = event.target.closest?.('button');
    if (!button) return;
    if (button.classList.contains('site-mobile-toggle')) requestAnimationFrame(syncButtons);
    if (button.id === 'wallet-btn' || button.id === 'mobile-wallet-btn') {
      if (button.id === 'mobile-wallet-btn') document.querySelector('.site-mobile-close')?.click();
      void connect(false);
    }
    if (button.id === 'wallet-switch-sepolia') void connect(true);
    if (button.id === 'wallet-disconnect' || button.id === 'mobile-wallet-disconnect') disconnect();
  });

  window.addEventListener('pagehide', disconnect);
})();
