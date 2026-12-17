import { StudioImage } from "@/components/art/Studio";
import { ReleaseHistory, ReleaseVersions, type ReleaseNotes } from "../ReleaseHistory";

const notes: ReleaseNotes = {
  "v3.3.5": [
    "Website verification archive",
    "Archived browser checks, performance results and production monitoring evidence. The deployed contracts and their ABIs were unchanged.",
  ],
  "v3.3.4": [
    "Public verification",
    "Added four languages to the verification center and separated database counts from on-chain profiles. All 450 contract tests passed in this release.",
  ],
  "v3.3.3": [
    "Subgraph deployment",
    "Resolved a dependency conflict that blocked the Subgraph deployment.",
  ],
  "v3.3.2": [
    "System verification",
    "Updated daily checks, website statistics and build verification.",
  ],
  "v3.3.1": [
    "SDK publishing",
    "Updated the REST SDK package to v0.3.2 to resolve a duplicate version.",
  ],
  "v3.3.0": [
    "Data synchronization",
    "Added checks after registry and Merkle root updates, with recovery for interrupted tasks.",
  ],
  "v3.2.0": [
    "Runtime verification",
    "Checked actual updates, skipped entries and remaining differences after each batch.",
  ],
  "v3.1.1": [
    "UK sanctions data",
    "Migrated the UK source to the UK Sanctions List (UKSL).",
  ],
  "v3.1.0": [
    "Sepolia contract release",
    "The August release tracked 53 fixes across contracts, the API gateway and data pipelines. The July engineering reviews used a different scope.",
    "All 449 contract tests passed for this version, including 15 new regression tests.",
  ],
  "v2.8.0": [
    "Wallet and language support",
    "Introduced Sepolia wallet connections, updated address checks and added 15 translated pages.",
  ],
  "v2.7.0-A+": [
    "Website and Subgraph",
    "Added support for four website languages and Guard entities in Subgraph v0.0.4. This release recorded 391 passing contract tests.",
  ],
  "v2.1.0": [
    "Guard architecture",
    "Added PreTransactionGuard for read-only checks before a transaction.",
  ],
  "v2.0.0": [
    "Wallet policies",
    "Introduced wallet-specific rules, QuarantineVault and CompliantStableCoin (fUSD).",
  ],
  "v1.0.0": [
    "Initial release",
    "Introduced OFAC list checks and programmable policies.",
  ],
};

export default function ContentChangelogEN() {
  return (
    <>
      <section className="cl-hero fio-page-hero">
        <div className="container">
          <div className="page-study"><StudioImage subject="release" compact priority /></div>
          <div className="reveal">
            <p className="micro">Changelog</p>
            <h1 className="display">Protocol <span>evolution</span></h1>
            <p className="lead" style={{ maxWidth: "600px", margin: "20px auto" }}>The website evidence archive, Sepolia contracts and REST SDK each have their own version. Test counts refer to the release shown.</p>
            <ReleaseVersions candidate="Release candidate" />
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
