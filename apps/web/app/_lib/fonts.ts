import { Inter } from "next/font/google";

/* Inter keeps the interface and display voice consistent. Data and code use
   the platform's native monospace face, avoiding a second font download. */
export const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans-nf",
  display: "swap",
});

export const fontVariableClassNames = inter.variable;
