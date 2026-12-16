export function RwaExample() {
  return (
    <pre tabIndex={0}>
      <span className="kw">import</span> <span className="str">"./CompliantStableCoin.sol"</span>;
      {'\n'}
      {'\n'}
      <span className="kw">interface</span> <span className="type">IEligibility</span> &#123;
      {'\n    '}function isAccredited(address to) external view returns (bool);
      {'\n    '}function isJurisdictionAllowed(address to) external view returns (bool);
      {'\n'}&#125;
      {'\n'}
      {'\n'}
      <span className="kw">contract</span> <span className="type">RWAToken</span>{' '}
      <span className="kw">is</span> <span className="type">CompliantStableCoin</span> &#123;
      {'\n    '}IEligibility immutable provider;
      {'\n'}
      {'\n    '}
      <span className="kw">constructor</span>(address engine, IEligibility registry)
      {'\n        '}CompliantStableCoin(<span className="str">"Real Estate Token"</span>,{' '}
      <span className="str">"RET"</span>, engine)
      {'\n    '}&#123;
      {'\n        '}require(address(registry).code.length != 0);
      {'\n        '}provider = registry;
      {'\n    '}&#125;
      {'\n'}
      {'\n    '}
      <span className="kw">function</span> <span className="func">_update</span>(address from,
      address to, uint256 amount)
      {'\n        '}
      <span className="kw">internal override</span>
      {'\n    '}&#123;
      {'\n        '}
      <span className="kw">if</span> (to != address(0)) &#123;
      {'\n            '}require(provider.<span className="func">isAccredited</span>(to));
      {'\n            '}require(provider.<span className="func">isJurisdictionAllowed</span>(to));
      {'\n        '}&#125;
      {'\n        '}super._update(from, to, amount);
      {'\n    '}&#125;
      {'\n'}&#125;
    </pre>
  );
}
