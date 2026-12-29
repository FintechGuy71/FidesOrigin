import { FidesOriginClient, FidesOriginError, type Chain } from '@fintechguy71/fidesorigin-sdk';

// The same-origin proxy authorizes requests and supplies the API key on the server.
const client = new FidesOriginClient({ baseUrl: window.location.origin });
const form = document.querySelector<HTMLFormElement>('#screen')!;
const address = document.querySelector<HTMLInputElement>('#address')!;
const network = document.querySelector<HTMLSelectElement>('#chain')!;
const button = document.querySelector<HTMLButtonElement>('#checkBtn')!;
const result = document.querySelector<HTMLElement>('#result')!;
const chains: Chain[] = ['sepolia', 'ethereum', 'polygon', 'bsc', 'arbitrum', 'base'];

for (const chain of chains) network.add(new Option(chain, chain));
button.disabled = false;
form.addEventListener('submit', async event => {
  event.preventDefault();
  const chain = chains.find(value => value === network.value);
  if (!chain) return;
  button.disabled = address.disabled = network.disabled = true;
  result.textContent = 'Checking address…';
  try {
    const row = await client.checkAddress(address.value.trim(), { chain, operation: 'screen' });
    const unavailable = row.errorCode || row.evaluationStatus === 'invalid'
      || row.evaluationStatus === 'unavailable' || row.risk.level === 'unknown';
    result.textContent = [
      `${row.address} (${row.chain})`,
      `Screening recommendation — ${row.screening?.action ?? 'review'}`,
      unavailable ? 'Score unavailable' : `Risk — ${row.risk.level} (${row.risk.score}/100)`,
      row.recordScope && `Record scope — ${row.recordScope}`,
      row.evaluationStatus && `Evaluation — ${row.evaluationStatus}`,
      row.issuerScreening && `Issuer status — ${row.issuerScreening.status}`,
      row.errorCode && `Error — ${row.errorCode}`,
      row.flags.length > 0 && `Flags — ${row.flags.join(', ')}`,
    ].filter(Boolean).join('\n');
  } catch (error) {
    result.textContent = error instanceof FidesOriginError
      ? `Screening unavailable (${error.code})`
      : 'Screening unavailable. Check the server connection.';
  } finally {
    button.disabled = address.disabled = network.disabled = false;
  }
});
