import { useEffect, useState } from "react";

/** A stable false value keeps SSR HTML deterministic; native links stay untouched. */
export function useHydrationReady() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}
