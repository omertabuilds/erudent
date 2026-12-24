import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const archivo = localFont({
  src: [
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "../../node_modules/@fontsource/archivo/files/archivo-latin-800-normal.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-archivo",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Erudent",
  description: "Ranked 1v1 math duels. Climb from Novice to Erudite.",
};

// Dark is the default. Before first paint: use the theme saved in Settings, otherwise light if the device asks for it.
// Then keep it in sync: when the device switches light/dark ("Device" choice) or another tab changes the setting.
// The key matches THEME_KEY in src/lib/preferences.ts.
const themeScript = `try{var k="erudent-theme",d=document.documentElement,m=matchMedia("(prefers-color-scheme: light)"),a=function(){try{var t=localStorage.getItem(k)}catch(e){}d.dataset.theme=t==="light"||t==="dark"?t:m.matches?"light":"dark"};a();m.addEventListener("change",a);addEventListener("storage",function(e){if(e.key===k||e.key===null)a()})}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="dark" className={archivo.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
