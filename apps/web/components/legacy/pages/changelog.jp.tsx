import { StudioImage } from "@/components/art/Studio";
import { ReleaseHistory, ReleaseVersions, type ReleaseNotes } from "../ReleaseHistory";

const notes: ReleaseNotes = {
  "v3.3.5": [
    "ウェブサイトの検証記録",
    "ブラウザテスト、性能測定、本番監視の記録を保存しました。コントラクトのアドレスと ABI に変更はありません。",
  ],
  "v3.3.4": [
    "公開検証",
    "4 言語の検証センターを開設し、データベースの記録数とオンチェーンのプロファイル数を分けて表示しました。この版のコントラクトテストは 450 件すべて合格しました。",
  ],
  "v3.3.3": [
    "サブグラフのデプロイ",
    "デプロイを妨げていた依存関係の競合を解消しました。",
  ],
  "v3.3.2": [
    "システムの検証",
    "日次チェック、ウェブサイトの集計方法、ビルド検証を更新しました。",
  ],
  "v3.3.1": [
    "SDK の公開",
    "REST SDK を v0.3.2 に更新し、バージョンの重複を解消しました。",
  ],
  "v3.3.0": [
    "データ同期",
    "レジストリと Merkle ルートの更新後に再照会し、中断したタスクを復旧できるようにしました。",
  ],
  "v3.2.0": [
    "実行結果の検証",
    "バッチごとに更新件数、スキップ件数、書き込み後の差分を確認するようにしました。",
  ],
  "v3.1.1": [
    "英国の制裁データ",
    "英国のデータソースを UK Sanctions List（UKSL）に変更しました。",
  ],
  "v3.1.0": [
    "Sepolia コントラクトのリリース",
    "8 月のリリースでは、コントラクト、API ゲートウェイ、データ処理に関する 53 件の修正を記録しました。7 月の社内レビューとは集計範囲が異なります。",
    "新たな回帰テスト 15 件を含め、この版のコントラクトテスト 449 件がすべて合格しました。",
  ],
  "v2.8.0": [
    "ウォレットと多言語対応",
    "Sepolia のウォレット接続機能を追加し、アドレス照会を改善しました。翻訳ページを 15 件追加しました。",
  ],
  "v2.7.0-A+": [
    "ウェブサイトとサブグラフ",
    "ウェブサイトを 4 言語に対応させ、サブグラフ v0.0.4 に Guard エンティティを追加しました。この版ではコントラクトテスト 391 件が合格しました。",
  ],
  "v2.1.0": [
    "Guard の導入",
    "取引前に読み取り専用の確認を行う PreTransactionGuard を追加しました。",
  ],
  "v2.0.0": [
    "ウォレット別のポリシー",
    "ウォレットごとのルール、QuarantineVault、CompliantStableCoin（fUSD）を導入しました。",
  ],
  "v1.0.0": [
    "初回リリース",
    "OFAC リストの照会とプログラム可能なポリシーを導入しました。",
  ],
};

export default function ContentChangelogJP() {
  return (
    <>
      <section className="cl-hero fio-page-hero">
        <div className="container">
          <div className="page-study"><StudioImage subject="release" compact priority /></div>
          <div className="reveal">
            <p className="micro">変更履歴</p>
            <h1 className="display">プロトコルの <span>進化</span></h1>
            <p className="lead" style={{ maxWidth: "600px", margin: "20px auto" }}>ウェブサイトの検証記録、Sepolia コントラクト、REST SDK はそれぞれ別のバージョンで管理しています。テスト件数は各リリース時点の記録です。</p>
            <ReleaseVersions candidate="リリース候補版" />
          </div>
        </div>
      </section>
      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <ReleaseHistory notes={notes} />
        </div>
      </section>
    </>
  );
}
