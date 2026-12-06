let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(apiBase: string): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const response = await fetch(`${apiBase}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        return response.ok;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

/** Retry once after a single-flight cookie refresh; concurrent 401s share it. */
export async function authedFetch(
  path: string,
  retry = true,
  apiBase = '/api/v1'
): Promise<Response> {
  const request = () =>
    fetch(`${apiBase}${path}`, {
      method: 'GET',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    });
  let response = await request();
  if (response.status === 401 && retry && (await refreshSession(apiBase))) {
    response = await request();
  }
  return response;
}

export function resetAuthFetchForTests(): void {
  refreshInFlight = null;
}
