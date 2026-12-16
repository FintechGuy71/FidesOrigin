import type { ComponentType } from "react";
import type { Locale } from "./locales";
import { siteMetrics } from "./metrics.generated";

import p_about_en from "@/components/legacy/pages/about.en";
import p_about_cn from "@/components/legacy/pages/about.cn";
import p_about_tw from "@/components/legacy/pages/about.tw";
import p_about_jp from "@/components/legacy/pages/about.jp";
import p_address_check_en from "@/components/legacy/pages/address-check.en";
import p_address_check_cn from "@/components/legacy/pages/address-check.cn";
import p_address_check_tw from "@/components/legacy/pages/address-check.tw";
import p_address_check_jp from "@/components/legacy/pages/address-check.jp";
import p_blog_en from "@/components/legacy/pages/blog.en";
import p_blog_cn from "@/components/legacy/pages/blog.cn";
import p_blog_tw from "@/components/legacy/pages/blog.tw";
import p_blog_jp from "@/components/legacy/pages/blog.jp";
import p_blog_hong_kong_stablecoin_license_en from "@/components/legacy/pages/blog-hong-kong-stablecoin-license.en";
import p_blog_hong_kong_stablecoin_license_jp from "@/components/legacy/pages/blog-hong-kong-stablecoin-license.jp";
import p_blog_hong_kong_stablecoin_license_cn from "@/components/legacy/pages/blog-hong-kong-stablecoin-license.cn";
import p_blog_hong_kong_stablecoin_license_tw from "@/components/legacy/pages/blog-hong-kong-stablecoin-license.tw";
import p_blog_mica_stablecoin_compliance_en from "@/components/legacy/pages/blog-mica-stablecoin-compliance.en";
import p_blog_mica_stablecoin_compliance_jp from "@/components/legacy/pages/blog-mica-stablecoin-compliance.jp";
import p_blog_mica_stablecoin_compliance_cn from "@/components/legacy/pages/blog-mica-stablecoin-compliance.cn";
import p_blog_mica_stablecoin_compliance_tw from "@/components/legacy/pages/blog-mica-stablecoin-compliance.tw";
import p_blog_ofac_sanctions_screening_blockchain_en from "@/components/legacy/pages/blog-ofac-sanctions-screening-blockchain.en";
import p_blog_ofac_sanctions_screening_blockchain_jp from "@/components/legacy/pages/blog-ofac-sanctions-screening-blockchain.jp";
import p_blog_ofac_sanctions_screening_blockchain_cn from "@/components/legacy/pages/blog-ofac-sanctions-screening-blockchain.cn";
import p_blog_ofac_sanctions_screening_blockchain_tw from "@/components/legacy/pages/blog-ofac-sanctions-screening-blockchain.tw";
import p_blog_travel_rule_on_chain_en from "@/components/legacy/pages/blog-travel-rule-on-chain.en";
import p_blog_travel_rule_on_chain_jp from "@/components/legacy/pages/blog-travel-rule-on-chain.jp";
import p_blog_travel_rule_on_chain_cn from "@/components/legacy/pages/blog-travel-rule-on-chain.cn";
import p_blog_travel_rule_on_chain_tw from "@/components/legacy/pages/blog-travel-rule-on-chain.tw";
import p_blog_why_on_chain_compliance_en from "@/components/legacy/pages/blog-why-on-chain-compliance.en";
import p_blog_why_on_chain_compliance_cn from "@/components/legacy/pages/blog-why-on-chain-compliance.cn";
import p_blog_why_on_chain_compliance_tw from "@/components/legacy/pages/blog-why-on-chain-compliance.tw";
import p_blog_why_on_chain_compliance_jp from "@/components/legacy/pages/blog-why-on-chain-compliance.jp";
import p_brand_en from "@/components/legacy/pages/brand.en";
import p_brand_cn from "@/components/legacy/pages/brand.cn";
import p_brand_tw from "@/components/legacy/pages/brand.tw";
import p_brand_jp from "@/components/legacy/pages/brand.jp";
import p_case_studies_en from "@/components/legacy/pages/case-studies.en";
import p_case_studies_cn from "@/components/legacy/pages/case-studies.cn";
import p_case_studies_tw from "@/components/legacy/pages/case-studies.tw";
import p_case_studies_jp from "@/components/legacy/pages/case-studies.jp";
import p_changelog_en from "@/components/legacy/pages/changelog.en";
import p_changelog_cn from "@/components/legacy/pages/changelog.cn";
import p_changelog_tw from "@/components/legacy/pages/changelog.tw";
import p_changelog_jp from "@/components/legacy/pages/changelog.jp";
import p_contact_en from "@/components/legacy/pages/contact.en";
import p_contact_cn from "@/components/legacy/pages/contact.cn";
import p_contact_tw from "@/components/legacy/pages/contact.tw";
import p_contact_jp from "@/components/legacy/pages/contact.jp";
import p_demo_en from "@/components/legacy/pages/demo.en";
import p_demo_cn from "@/components/legacy/pages/demo.cn";
import p_demo_tw from "@/components/legacy/pages/demo.tw";
import p_demo_jp from "@/components/legacy/pages/demo.jp";
import p_docs_en from "@/components/legacy/pages/docs.en";
import p_docs_cn from "@/components/legacy/pages/docs.cn";
import p_docs_tw from "@/components/legacy/pages/docs.tw";
import p_docs_jp from "@/components/legacy/pages/docs.jp";
import p_docs_api_en from "@/components/legacy/pages/docs-api.en";
import p_docs_api_cn from "@/components/legacy/pages/docs-api.cn";
import p_docs_api_tw from "@/components/legacy/pages/docs-api.tw";
import p_docs_api_jp from "@/components/legacy/pages/docs-api.jp";
import p_docs_sdk_en from "@/components/legacy/pages/docs-sdk.en";
import p_docs_sdk_cn from "@/components/legacy/pages/docs-sdk.cn";
import p_docs_sdk_tw from "@/components/legacy/pages/docs-sdk.tw";
import p_docs_sdk_jp from "@/components/legacy/pages/docs-sdk.jp";
import p_pricing_en from "@/components/legacy/pages/pricing.en";
import p_pricing_cn from "@/components/legacy/pages/pricing.cn";
import p_pricing_tw from "@/components/legacy/pages/pricing.tw";
import p_pricing_jp from "@/components/legacy/pages/pricing.jp";
import p_privacy_en from "@/components/legacy/pages/privacy.en";
import p_privacy_cn from "@/components/legacy/pages/privacy.cn";
import p_privacy_tw from "@/components/legacy/pages/privacy.tw";
import p_privacy_jp from "@/components/legacy/pages/privacy.jp";
import p_security_en from "@/components/legacy/pages/security.en";
import p_security_cn from "@/components/legacy/pages/security.cn";
import p_security_tw from "@/components/legacy/pages/security.tw";
import p_security_jp from "@/components/legacy/pages/security.jp";
import p_terms_en from "@/components/legacy/pages/terms.en";
import p_terms_cn from "@/components/legacy/pages/terms.cn";
import p_terms_tw from "@/components/legacy/pages/terms.tw";
import p_terms_jp from "@/components/legacy/pages/terms.jp";
import p_use_cases_rwa_tokenization_en from "@/components/legacy/pages/use-cases-rwa-tokenization.en";
import p_use_cases_rwa_tokenization_cn from "@/components/legacy/pages/use-cases-rwa-tokenization.cn";
import p_use_cases_rwa_tokenization_tw from "@/components/legacy/pages/use-cases-rwa-tokenization.tw";
import p_use_cases_rwa_tokenization_jp from "@/components/legacy/pages/use-cases-rwa-tokenization.jp";
import p_use_cases_smart_wallet_en from "@/components/legacy/pages/use-cases-smart-wallet.en";
import p_use_cases_smart_wallet_cn from "@/components/legacy/pages/use-cases-smart-wallet.cn";
import p_use_cases_smart_wallet_tw from "@/components/legacy/pages/use-cases-smart-wallet.tw";
import p_use_cases_smart_wallet_jp from "@/components/legacy/pages/use-cases-smart-wallet.jp";
import p_use_cases_stablecoin_compliance_en from "@/components/legacy/pages/use-cases-stablecoin-compliance.en";
import p_use_cases_stablecoin_compliance_cn from "@/components/legacy/pages/use-cases-stablecoin-compliance.cn";
import p_use_cases_stablecoin_compliance_tw from "@/components/legacy/pages/use-cases-stablecoin-compliance.tw";
import p_use_cases_stablecoin_compliance_jp from "@/components/legacy/pages/use-cases-stablecoin-compliance.jp";
import p_verification_en from "@/components/legacy/pages/verification.en";
import p_verification_cn from "@/components/legacy/pages/verification.cn";
import p_verification_tw from "@/components/legacy/pages/verification.tw";
import p_verification_jp from "@/components/legacy/pages/verification.jp";

export type PageMeta = { title: string; description: string };
export type PageDef = {
  available: readonly Locale[];
  wallet: boolean;
  meta: Partial<Record<Locale, PageMeta>>;
};

export const pageDefs: Record<string, PageDef> = {
    "about": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "About — FidesOrigin | Programmable On-Chain Compliance", description: "FidesOrigin is building the infrastructure for programmable on-chain compliance. Meet the team behind the protocol." },
      cn: { title: "关于我们 — FidesOrigin | 可编程的链上合规", description: "FidesOrigin 正在构建可编程链上合规的基础设施。来了解协议背后的团队。" },
      tw: { title: "關於我們 — FidesOrigin | 可編程的鏈上合規", description: "FidesOrigin 正在構建可編程鏈上合規的基礎設施。來了解協議背後的團隊。" },
      jp: { title: "私たちについて — FidesOrigin | プログラマブルなオンチェーン・コンプライアンス", description: "FidesOrigin はプログラマブルなオンチェーン・コンプライアンスのインフラを構築しています。プロトコルを支えるチームをご紹介します。" },
      },
    },
    "address-check": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: true,
      meta: {
      en: { title: "Address Risk Check | FidesOrigin", description: `Check an Ethereum address against ${siteMetrics.riskAddresses} risk intelligence records from OFAC, UKSL, OpenSanctions, Scam Sniffer, and other identified sources.` },
      cn: { title: "地址风险查询 | FidesOrigin", description: `查询以太坊地址风险，核对 ${siteMetrics.riskAddresses} 条风险情报记录，来源包括 OFAC、UKSL、OpenSanctions、Scam Sniffer 及其他明确标注的数据源。` },
      tw: { title: "地址風險查詢 | FidesOrigin", description: `查詢以太坊地址風險，核對 ${siteMetrics.riskAddresses} 條風險情報記錄，來源包括 OFAC、UKSL、OpenSanctions、Scam Sniffer 及其他明確標注的數據源。` },
      jp: { title: "アドレスリスクチェック | FidesOrigin", description: `OFAC、UKSL、OpenSanctions、Scam Sniffer などの明示されたソースに基づく ${siteMetrics.riskAddresses} 件のリスクインテリジェンス記録で、イーサリアムアドレスを確認します。` },
      },
    },
    "brand": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Brand Assets — FidesOrigin", description: "FidesOrigin brand book: logo, palette, typography, and the transaction path illustrations. Assets for press, partnerships, and integrations." },
      cn: { title: "品牌资产 — FidesOrigin", description: "FidesOrigin 品牌手册：标识、色板、字体与交易路径插图。供媒体、合作伙伴与集成方使用。" },
      tw: { title: "品牌資產 — FidesOrigin", description: "FidesOrigin 品牌手冊：標識、色板、字體與交易路徑插圖。供媒體、合作夥伴與整合方使用。" },
      jp: { title: "ブランドアセット — FidesOrigin", description: "FidesOrigin ブランドブック：ロゴ、パレット、タイポグラフィ、取引経路の図版。プレス・パートナー・連携向け。" },
      },
    },
    "blog": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "FidesOrigin Blog — Insights on On-Chain Compliance", description: "Deep dives into programmable on-chain compliance, risk engines, and the future of DeFi regulation." },
      cn: { title: "FidesOrigin 博客 — 链上合规深度洞察", description: "风险引擎、DeFi 监管与确定性合规架构的深度解析。" },
      tw: { title: "FidesOrigin 部落格 — 鏈上合規深度洞察", description: "風險引擎、DeFi 監管與確定性合規架構的深度解析。" },
      jp: { title: "FidesOrigin ブログ — オンチェーンコンプライアンスのインサイト", description: "リスクエンジン、DeFi 規制、決定論的コンプライアンスのアーキテクチャを深掘りします。" },
      },
    },
    "blog/hong-kong-stablecoin-license": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Hong Kong Stablecoin Issuer Licensing: Requirements and Control Boundaries — FidesOrigin Blog", description: "Map Hong Kong's Stablecoins Ordinance, reserve and redemption duties, and operational evidence to bounded on-chain controls." },
      cn: { title: "中国香港稳定币发行方牌照：要求与控制边界 — FidesOrigin 博客", description: "梳理中国香港《稳定币条例》、储备与赎回义务、运营证据及链上控制的适用边界。" },
      tw: { title: "中國香港穩定幣發行方牌照：要求與控制邊界 — FidesOrigin 部落格", description: "梳理中國香港《穩定幣條例》、儲備與贖回義務、營運證據及鏈上控制的適用邊界。" },
      jp: { title: "香港のステーブルコイン発行者ライセンス：要件と制御の境界 — FidesOrigin ブログ", description: "香港のステーブルコイン条例、リザーブ・償還義務、運用証拠、オンチェーン制御の適用境界を整理します。" },
      },
    },
    "blog/mica-stablecoin-compliance": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "MiCA Stablecoins: ART/EMT Classification, Redemption and Control Boundaries — FidesOrigin Blog", description: "Distinguish MiCA ART and EMT duties, reserve and redemption evidence, and the actual scope of on-chain token controls." },
      cn: { title: "MiCA 稳定币：ART／EMT 分类、赎回与控制边界 — FidesOrigin 博客", description: "区分 MiCA 的 ART 与 EMT 义务、储备与赎回证据，以及链上代币控制的实际范围。" },
      tw: { title: "MiCA 穩定幣：ART／EMT 分類、贖回與控制邊界 — FidesOrigin 部落格", description: "區分 MiCA 的 ART 與 EMT 義務、儲備與贖回證據，以及鏈上代幣控制的實際範圍。" },
      jp: { title: "MiCA ステーブルコイン：ART／EMT 分類、償還、制御の境界 — FidesOrigin ブログ", description: "MiCA の ART・EMT 義務、リザーブ・償還証拠、オンチェーントークン制御の実際の範囲を整理します。" },
      },
    },
    "blog/ofac-sanctions-screening-blockchain": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "OFAC Blockchain Screening: Lists, Ownership, Risk Data and Control Boundaries — FidesOrigin Blog", description: "Combine OFAC list screening, ownership due diligence, source governance, and bounded on-chain execution controls." },
      cn: { title: "OFAC 区块链筛查：名单、所有权、风险数据与控制边界 — FidesOrigin 博客", description: "结合 OFAC 名单筛查、所有权尽职调查、来源治理与有边界的链上执行控制。" },
      tw: { title: "OFAC 區塊鏈篩查：名單、所有權、風險資料與控制邊界 — FidesOrigin 部落格", description: "結合 OFAC 名單篩查、所有權盡職調查、來源治理與有邊界的鏈上執行控制。" },
      jp: { title: "OFAC ブロックチェーンスクリーニング：リスト、所有権、リスクデータ、制御の境界 — FidesOrigin ブログ", description: "OFAC リスト照合、所有権デューデリジェンス、ソースガバナンス、オンチェーン実行制御の境界を整理します。" },
      },
    },
    "blog/travel-rule-on-chain": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Travel Rule Architecture: VASP Messaging and On-Chain Controls — FidesOrigin Blog", description: "Travel Rule architecture for VASPs and stablecoins: jurisdiction-specific scope, secure information exchange, and bounded on-chain controls." },
      cn: { title: "旅行规则架构：VASP 信息交换与链上控制 — FidesOrigin 博客", description: "面向 VASP 与稳定币的旅行规则架构：辖区适用范围、安全信息交换与有边界的链上控制。" },
      tw: { title: "旅行規則架構：VASP 資訊交換與鏈上控制 — FidesOrigin 部落格", description: "面向 VASP 與穩定幣的旅行規則架構：轄區適用範圍、安全資訊交換與有邊界的鏈上控制。" },
      jp: { title: "トラベルルールの設計：VASP 情報交換とオンチェーン制御 — FidesOrigin ブログ", description: "VASP とステーブルコインのためのトラベルルール設計。管轄区域ごとの適用範囲、安全な情報交換、境界を明示したオンチェーン制御。" },
      },
    },
    "blog/why-on-chain-compliance": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "On-Chain Control Architecture: Execution, Evidence and Failure Boundaries — FidesOrigin Blog", description: "A source-aligned architecture for execution guarantees, off-chain evidence, measured reliability, and explicit failure boundaries." },
      cn: { title: "链上控制架构：执行、证据与失败边界 — FidesOrigin 博客", description: "与源码一致的架构：执行保证、链下证据、可测量可靠性与明确的失败边界。" },
      tw: { title: "鏈上控制架構：執行、證據與失敗邊界 — FidesOrigin 部落格", description: "與原始碼一致的架構：執行保證、鏈下證據、可測量可靠性與明確的失敗邊界。" },
      jp: { title: "オンチェーン制御アーキテクチャ：実行、証拠、障害の境界 — FidesOrigin ブログ", description: "実行保証、オフチェーン証拠、測定可能な信頼性、明示的な障害境界をソースに沿って整理します。" },
      },
    },
    "case-studies": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Integration Scenarios — FidesOrigin", description: "Explore design examples for stablecoin, tokenized real estate, and smart-wallet integrations. See which controls require additional implementation and testing." },
      cn: { title: "集成场景 — FidesOrigin", description: "了解稳定币、房产代币和智能钱包的集成设计示例，区分已实现的功能、拟议方案与部署前需要核验的事项。" },
      tw: { title: "整合情境 — FidesOrigin", description: "瞭解穩定幣、不動產代幣與智慧錢包的整合設計範例，區分已實作的功能、規劃中的方案與部署前的查核項目。" },
      jp: { title: "連携シナリオ — FidesOrigin", description: "ステーブルコイン、不動産トークン、スマートウォレットの設計例から、実装済みの機能と追加の開発や検証が必要な項目を確認できます。" },
      },
    },
    "changelog": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Changelog — FidesOrigin | Protocol Updates", description: "Follow protocol changes, engineering reviews, and product releases for FidesOrigin." },
      cn: { title: "更新日志 — FidesOrigin | 协议动态", description: "查看 FidesOrigin 的协议更新、工程审查和产品发布记录。" },
      tw: { title: "更新日誌 — FidesOrigin | 協議動態", description: "查看 FidesOrigin 的協議更新、工程審查與產品發布紀錄。" },
      jp: { title: "変更履歴 — FidesOrigin | プロトコル更新", description: "FidesOrigin のプロトコル更新、技術レビュー、製品リリースの記録をご覧いただけます。" },
      },
    },
    "contact": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Contact — FidesOrigin | Request a Demo", description: "Get in touch with the FidesOrigin team. Request a demo, discuss your compliance needs, or explore partnership opportunities." },
      cn: { title: "联系我们 — FidesOrigin | 预约演示", description: "联系 FidesOrigin 团队，预约产品演示，讨论资产类型、接入需求、部署环境或合作机会。" },
      tw: { title: "聯絡我們 — FidesOrigin | 預約示範", description: "聯絡 FidesOrigin 團隊，預約產品示範，討論資產類型、整合需求、部署環境或合作機會。" },
      jp: { title: "お問い合わせ — FidesOrigin | デモのご依頼", description: "FidesOrigin のデモのご依頼、対象資産や連携方法、導入環境、提携に関するご相談を承ります。" },
      },
    },
    "demo": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Address Screening Demo — FidesOrigin", description: "Look up an Ethereum address through the public risk API and inspect the available records, risk score, and contributing factors." },
      cn: { title: "地址筛查演示 — FidesOrigin", description: "通过公开风险接口查询以太坊地址，查看匹配记录、风险评分和风险因素。" },
      tw: { title: "地址篩查示範 — FidesOrigin", description: "透過公開風險介面查詢以太坊地址，查看符合的紀錄、風險評分與影響因素。" },
      jp: { title: "アドレス照合デモ — FidesOrigin", description: "公開リスク API でイーサリアムアドレスを照合し、該当する記録やリスクスコア、判定要因を確認できます。" },
      },
    },
    "docs": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Documentation — FidesOrigin", description: "FidesOrigin documentation. Quick start, core concepts, Guard integration, architecture overview." },
      cn: { title: "文档 — FidesOrigin", description: "FidesOrigin 文档。快速开始、核心概念、架构概览。" },
      tw: { title: "文件 — FidesOrigin", description: "FidesOrigin 文件。快速開始、核心概念、架構概覽。" },
      jp: { title: "ドキュメント — FidesOrigin", description: "FidesOrigin ドキュメント。クイックスタート、核心概念、アーキテクチャ概要。" },
      },
    },
    "docs/api": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "API Reference — FidesOrigin", description: "FidesOrigin REST API reference. Endpoints for address risk checks, rules, batch screening, and monitoring." },
      cn: { title: "API 参考 — FidesOrigin", description: "FidesOrigin REST API 参考。地址风险检查、规则管理和风险评估的端点。" },
      tw: { title: "API 參考 — FidesOrigin", description: "FidesOrigin REST API 參考。地址風險檢查、規則管理和風險評估的端點。" },
      jp: { title: "API リファレンス — FidesOrigin", description: "FidesOrigin REST API リファレンス。アドレスリスクチェック、ルール管理、リスク評価のエンドポイント。" },
      },
    },
    "docs/sdk": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "SDK — FidesOrigin", description: "FidesOrigin JavaScript SDK. Install, configure, and integrate on-chain compliance with Guard support." },
      cn: { title: "SDK — FidesOrigin", description: "FidesOrigin JavaScript SDK。安装、配置并集成链上合规。" },
      tw: { title: "SDK — FidesOrigin", description: "FidesOrigin JavaScript SDK。安裝、配置並集成鏈上合規。" },
      jp: { title: "SDK — FidesOrigin", description: "FidesOrigin JavaScript SDK。インストール、設定、オンチェーン・コンプライアンスの統合。" },
      },
    },
    "pricing": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Pricing — FidesOrigin | Sepolia Evaluation Plans", description: "Compare Sepolia testnet evaluation options, indicative pricing, and the scope of integration support." },
      cn: { title: "定价 — FidesOrigin | Sepolia 评估方案", description: "比较 Sepolia 测试网评估方案、预估报价和技术接入支持范围。" },
      tw: { title: "定價 — FidesOrigin | Sepolia 評估方案", description: "比較 Sepolia 測試網評估方案、預估報價與技術整合支援範圍。" },
      jp: { title: "料金 — FidesOrigin | Sepolia 評価プラン", description: "Sepolia テストネットでの評価プラン、参考料金、技術連携サポートの範囲を比較できます。" },
      },
    },
    "privacy": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Privacy Policy — FidesOrigin", description: "FidesOrigin privacy policy. How we handle data, cookies, and user information." },
      cn: { title: "隐私政策 — FidesOrigin", description: "FidesOrigin 隐私政策。我们如何处理数据、Cookie 和用户信息。" },
      tw: { title: "隱私政策 — FidesOrigin", description: "FidesOrigin 隱私政策。我們如何處理數據、Cookie 和用戶信息。" },
      jp: { title: "プライバシーポリシー — FidesOrigin", description: "FidesOrigin プライバシーポリシー。データ、Cookie、ユーザー情報の取り扱いについて。" },
      },
    },
    "security": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Security & Internal Engineering Reviews — FidesOrigin", description: "Review the scope of internal engineering checks, security controls, and supporting evidence for the FidesOrigin protocol." },
      cn: { title: "安全与内部工程审查 — FidesOrigin", description: "查看 FidesOrigin 协议的内部工程审查范围、安全控制措施和相关证据。" },
      tw: { title: "安全與內部工程審查 — FidesOrigin", description: "查看 FidesOrigin 協議的內部工程審查範圍、安全控制措施與相關佐證。" },
      jp: { title: "セキュリティと社内技術レビュー — FidesOrigin", description: "FidesOrigin プロトコルの社内技術レビューの範囲、セキュリティ対策と関連資料を確認できます。" },
      },
    },
    "terms": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Terms of Service — FidesOrigin", description: "FidesOrigin terms of service. Rules and conditions for using our platform." },
      cn: { title: "服务条款 — FidesOrigin", description: "FidesOrigin 服务条款。使用我们平台的规则和条件。" },
      tw: { title: "服務條款 — FidesOrigin", description: "FidesOrigin 服務條款。使用我們平台的規則和條件。" },
      jp: { title: "利用規約 — FidesOrigin", description: "FidesOrigin 利用規約。プラットフォームの使用ルールと条件。" },
      },
    },
    "use-cases/rwa-tokenization": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "RWA Transfer Controls — FidesOrigin", description: "Design tokenized asset integrations with eligibility evidence, jurisdiction policies, and explicit transfer-control boundaries." },
      cn: { title: "RWA 代币化控制 — FidesOrigin", description: "设计资产代币化的资格证据、司法辖区策略与转账控制，明确证明提供方、覆盖调用和法律审查边界。" },
      tw: { title: "RWA 代幣化控制 — FidesOrigin", description: "設計資產代幣化的資格證據、司法轄區策略與轉帳控制，明確證明提供方、覆蓋呼叫和法律審查邊界。" },
      jp: { title: "RWA 移転制御 — FidesOrigin", description: "資格証拠、管轄区域ポリシー、移転制御を設計し、証明プロバイダー、対象呼び出し、法的レビューの境界を明示します。" },
      },
    },
    "use-cases/smart-wallet": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Smart Wallet Execution Controls — FidesOrigin", description: "Review direct and signature-relayed wallet execution controls, owner policies, hook behavior, and ERC-4337 integration boundaries." },
      cn: { title: "智能钱包执行控制 — FidesOrigin", description: "查看直接与签名中继钱包的执行控制、所有者策略、钩子行为，以及 ERC-4337 和委托能力的集成边界。" },
      tw: { title: "智能錢包執行控制 — FidesOrigin", description: "檢視直接與簽章中繼錢包的執行控制、擁有者策略、鉤子行為，以及 ERC-4337 和委派能力的整合邊界。" },
      jp: { title: "スマートウォレット実行制御 — FidesOrigin", description: "直接・署名リレー実行の制御、所有者ポリシー、フック動作、ERC-4337 統合の境界を確認できます。" },
      },
    },
    "use-cases/stablecoin-compliance": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Stablecoin Execution Controls — FidesOrigin", description: "Configure stablecoin mint, burn, and transfer controls with explicit policy switches, risk data, and operational evidence boundaries." },
      cn: { title: "稳定币执行控制 — FidesOrigin", description: "配置稳定币铸造、销毁与转账控制，明确策略开关、风险数据及运营证据边界。" },
      tw: { title: "穩定幣執行控制 — FidesOrigin", description: "配置穩定幣鑄造、銷毀與轉帳控制，明確策略開關、風險資料及營運證據邊界。" },
      jp: { title: "ステーブルコイン実行制御 — FidesOrigin", description: "ステーブルコインのミント、バーン、移転制御を設定し、ポリシースイッチ、リスクデータ、運用証拠の境界を明示します。" },
      },
    },
    "verification": {
      available: ["en", "cn", "tw", "jp"] as const,
      wallet: false,
      meta: {
      en: { title: "Public Verification Center — FidesOrigin", description: "Verify live public metrics, Sepolia contract deployments, address risk, and downloadable release evidence." },
      cn: { title: "公开验证中心 — FidesOrigin", description: "独立核验实时公开指标、Sepolia 合约部署、地址风险与可下载的发布证据。" },
      tw: { title: "公開驗證中心 — FidesOrigin", description: "獨立核驗即時公開指標、Sepolia 合約部署、地址風險與可下載的發布證據。" },
      jp: { title: "公開検証センター — FidesOrigin", description: "ライブ公開指標、Sepolia コントラクト、アドレスリスク、ダウンロード可能なリリース証拠を独立して検証できます。" },
      },
    },
};

export const pageContent: Record<string, Partial<Record<Locale, ComponentType>>> = {
    "about": { en: p_about_en, cn: p_about_cn, tw: p_about_tw, jp: p_about_jp },
    "address-check": { en: p_address_check_en, cn: p_address_check_cn, tw: p_address_check_tw, jp: p_address_check_jp },
    "brand": { en: p_brand_en, cn: p_brand_cn, tw: p_brand_tw, jp: p_brand_jp },
    "blog": { en: p_blog_en, cn: p_blog_cn, tw: p_blog_tw, jp: p_blog_jp },
    "blog/hong-kong-stablecoin-license": { en: p_blog_hong_kong_stablecoin_license_en, cn: p_blog_hong_kong_stablecoin_license_cn, tw: p_blog_hong_kong_stablecoin_license_tw, jp: p_blog_hong_kong_stablecoin_license_jp },
    "blog/mica-stablecoin-compliance": { en: p_blog_mica_stablecoin_compliance_en, cn: p_blog_mica_stablecoin_compliance_cn, tw: p_blog_mica_stablecoin_compliance_tw, jp: p_blog_mica_stablecoin_compliance_jp },
    "blog/ofac-sanctions-screening-blockchain": { en: p_blog_ofac_sanctions_screening_blockchain_en, cn: p_blog_ofac_sanctions_screening_blockchain_cn, tw: p_blog_ofac_sanctions_screening_blockchain_tw, jp: p_blog_ofac_sanctions_screening_blockchain_jp },
    "blog/travel-rule-on-chain": { en: p_blog_travel_rule_on_chain_en, cn: p_blog_travel_rule_on_chain_cn, tw: p_blog_travel_rule_on_chain_tw, jp: p_blog_travel_rule_on_chain_jp },
    "blog/why-on-chain-compliance": { en: p_blog_why_on_chain_compliance_en, cn: p_blog_why_on_chain_compliance_cn, tw: p_blog_why_on_chain_compliance_tw, jp: p_blog_why_on_chain_compliance_jp },
    "case-studies": { en: p_case_studies_en, cn: p_case_studies_cn, tw: p_case_studies_tw, jp: p_case_studies_jp },
    "changelog": { en: p_changelog_en, cn: p_changelog_cn, tw: p_changelog_tw, jp: p_changelog_jp },
    "contact": { en: p_contact_en, cn: p_contact_cn, tw: p_contact_tw, jp: p_contact_jp },
    "demo": { en: p_demo_en, cn: p_demo_cn, tw: p_demo_tw, jp: p_demo_jp },
    "docs": { en: p_docs_en, cn: p_docs_cn, tw: p_docs_tw, jp: p_docs_jp },
    "docs/api": { en: p_docs_api_en, cn: p_docs_api_cn, tw: p_docs_api_tw, jp: p_docs_api_jp },
    "docs/sdk": { en: p_docs_sdk_en, cn: p_docs_sdk_cn, tw: p_docs_sdk_tw, jp: p_docs_sdk_jp },
    "pricing": { en: p_pricing_en, cn: p_pricing_cn, tw: p_pricing_tw, jp: p_pricing_jp },
    "privacy": { en: p_privacy_en, cn: p_privacy_cn, tw: p_privacy_tw, jp: p_privacy_jp },
    "security": { en: p_security_en, cn: p_security_cn, tw: p_security_tw, jp: p_security_jp },
    "terms": { en: p_terms_en, cn: p_terms_cn, tw: p_terms_tw, jp: p_terms_jp },
    "use-cases/rwa-tokenization": { en: p_use_cases_rwa_tokenization_en, cn: p_use_cases_rwa_tokenization_cn, tw: p_use_cases_rwa_tokenization_tw, jp: p_use_cases_rwa_tokenization_jp },
    "use-cases/smart-wallet": { en: p_use_cases_smart_wallet_en, cn: p_use_cases_smart_wallet_cn, tw: p_use_cases_smart_wallet_tw, jp: p_use_cases_smart_wallet_jp },
    "use-cases/stablecoin-compliance": { en: p_use_cases_stablecoin_compliance_en, cn: p_use_cases_stablecoin_compliance_cn, tw: p_use_cases_stablecoin_compliance_tw, jp: p_use_cases_stablecoin_compliance_jp },
    "verification": { en: p_verification_en, cn: p_verification_cn, tw: p_verification_tw, jp: p_verification_jp },
};
