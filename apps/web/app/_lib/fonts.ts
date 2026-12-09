import { Inter, Instrument_Serif } from "next/font/google";

/* Inter keeps the interface and body voice consistent. Data and code use
   the platform's native monospace face, avoiding a second font download.

   Instrument Serif carries the display voice — headlines, pull quotes and
   large figures. It is Latin-only by design: CJK glyphs fall through to the
   sans stack, so no CJK serif is ever downloaded (the repo ships no CJK
   serif face at all — one ~700 KB download per locale would wreck LCP on
   /cn /tw /jp). */
export const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans-nf",
  display: "swap",
});

export const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-display-nf",
  display: "swap",
});

export const fontVariableClassNames = `${inter.variable} ${instrumentSerif.variable}`;