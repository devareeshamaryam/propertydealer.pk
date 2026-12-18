 import type { Metadata, Viewport } from "next";
import { Geist, Inter, Open_Sans, Poppins, Roboto } from "next/font/google";
import "./globals.css";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Providers } from "./providers";
import { AuthProvider } from "@/context/auth-context";
import StructuredData from "@/components/StructuredData";
import ChunkReloadGuard from "@/components/ChunkReloadGuard";
import ScrollRestorer from "@/components/ScrollRestorer";
import { SiteSettingsProvider } from "@/components/SiteSettingsProvider";
import PushPrompt from "@/components/push/PushPrompt";
import { MaterialTypesProvider } from "@/components/MaterialTypesProvider";
import { getMaterialTypes } from "@/lib/materials";
import { getSiteSettings } from "@/lib/site-settings.server";
import { isHex, themeStyle } from "@/lib/site-settings";
import { verificationCodes } from "@/lib/verification";
import WhatsAppRef from '@/components/WhatsAppRef';

// ✅ Sirf Geist Sans — Mono hata diya (FCP improve)
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  // ✅ Sirf zaruri weights load karo
  weight: ["400", "500", "600", "700"],
  display: "swap", // ✅ Font load hone tak system font dikhao
});

/*
 * The other fonts the admin can pick in Settings → Appearance. Declaring them
 * costs nothing until one is chosen: preload is off, and a browser only
 * downloads a font file when some text is actually set in it.
 */
// next/font needs literal options here, so each one is spelled out.
const inter = Inter({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap", preload: false, variable: "--font-inter" });
const poppins = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap", preload: false, variable: "--font-poppins" });
const roboto = Roboto({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap", preload: false, variable: "--font-roboto" });
const openSans = Open_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap", preload: false, variable: "--font-open-sans" });

const metadataBase: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'https://propertydealer.pk'),
  title: {
    default: "Property Dealer | Buy, Sell & Rent Property",
    // "%s " put a trailing space inside every page's <title>. Left as a bare
    // "%s" rather than appending a brand suffix: these pages are ranked, and
    // rewriting every title tag on the site is not a tidy-up.
    template: "%s"
  },
  description: "Property Dealer is a property buying and selling marketplace across Pakistan, connecting buyers and sellers for residential and commercial real estate.",
  keywords: ["property portal pakistan", "Property Dealer", "houses for rent multan", "apartments for sale lahore", "plots karachi", "commercial property islamabad"],
  authors: [{ name: "Property Dealer Team" }],
  creator: "Property Dealer",
  publisher: "Property Dealer",
  formatDetection: {
    email: false,
    address: true,
    telephone: true,
  },
  openGraph: {
    type: 'website',
    locale: 'en_PK',
    url: process.env.NEXT_PUBLIC_SITE_URL || 'https://propertydealer.pk',
    siteName: 'Property Dealer',
    title: 'Property Dealer | Buy, Sell & Rent Property',
    description: "Property Dealer is a property buying and selling marketplace across Pakistan, connecting buyers and sellers for residential and commercial real estate.",
    images: [
      {
        url: '/og-image.jpg',
        width: 1200,
        height: 630,
        alt: 'Property Dealer Property Portal',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Property Dealer - Property Portal Pakistan',
    description: 'Find properties for rent and sale in Pakistan.',
    images: ['/og-image.jpg'],
  },
  robots: {
    index: true,
    follow: true,
  },
};

/*
 * The defaults above, with whatever the admin has set in Settings → General
 * (default title and description, share image, Search Console verification)
 * and Settings → Appearance (favicon). Empty settings leave the built-in
 * values alone — these pages are ranked, so nothing changes unless someone
 * changes it on purpose.
 */
export async function generateMetadata(): Promise<Metadata> {
  const s = await getSiteSettings();
  const meta: Metadata = { ...metadataBase };
  if (s.seoTitle) {
    meta.title = { default: s.seoTitle, template: "%s" };
    meta.openGraph = { ...meta.openGraph, title: s.seoTitle };
  }
  if (s.seoDescription) {
    meta.description = s.seoDescription;
    meta.openGraph = { ...meta.openGraph, description: s.seoDescription };
  }
  if (s.ogImageUrl) {
    meta.openGraph = { ...meta.openGraph, images: [{ url: s.ogImageUrl, width: 1200, height: 630 }] };
    meta.twitter = { ...meta.twitter, images: [s.ogImageUrl] };
  }
  if (s.siteName) {
    meta.openGraph = { ...meta.openGraph, siteName: s.siteName };
    meta.authors = [{ name: `${s.siteName} Team` }];
    meta.creator = s.siteName;
    meta.publisher = s.siteName;
  }
  // Search Console / Bing codes, cleaned of whatever was pasted around them (lib/verification.ts).
  const google = verificationCodes(s.googleVerification);
  const bing = verificationCodes(s.bingVerification);
  if (google.length || bing.length) {
    meta.verification = {
      ...(google.length ? { google: google.length === 1 ? google[0] : google } : {}),
      ...(bing.length ? { other: { 'msvalidate.01': bing } } : {}),
    };
  }
  /*
   * The favicon from Settings → Appearance, and only that one: the built-in
   * favicon.ico now lives in public/ (still served at /favicon.ico) instead
   * of app/, where Next added it to every page ahead of the admin's — so
   * browsers kept showing the old one. A PNG made from the same picture
   * (/api/push/icon.png) is listed too, for browsers and iPhones that don't
   * take .webp or .svg icons.
   */
  if (s.faviconUrl) {
    const v = encodeURIComponent((s.faviconUrl.split('/').pop() || '1').slice(0, 60));
    const png = `/api/push/icon.png?v=${v}`;
    meta.icons = {
      icon: [{ url: png, type: 'image/png', sizes: '192x192' }, { url: s.faviconUrl }],
      shortcut: png,
      apple: [{ url: png, sizes: '192x192' }],
    };
  } else {
    meta.icons = { icon: '/favicon.ico', shortcut: '/favicon.ico' };
  }
  return meta;
}

/*
 * The address-bar colour phone browsers (Chrome on Android, Safari on iPhone)
 * paint around the page — Settings → Appearance. White matches the header.
 */
export async function generateViewport(): Promise<Viewport> {
  const s = await getSiteSettings();
  return { themeColor: isHex(s.browserBarColor) ? s.browserBarColor : "#ffffff" };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [settings, materialTypes] = await Promise.all([getSiteSettings(), getMaterialTypes()]);
  const fontVariables = [geistSans, inter, poppins, roboto, openSans].map((f) => f.variable).join(" ");

  return (
    // Colours, radius and font from Settings → Appearance, as CSS variables:
    // every component reads them through the Tailwind tokens.
    <html lang="en" className={fontVariables} style={themeStyle(settings)}>
      <body className="antialiased">
        <WhatsAppRef />
        {/* First, and outside the providers: a stale document that cannot load
            its chunks must still be able to rescue itself. */}
        <ChunkReloadGuard />
        <ScrollRestorer />
        <Providers>
          <AuthProvider>
            <TooltipProvider>
              <SiteSettingsProvider value={settings}>
                <MaterialTypesProvider value={materialTypes}>
                  <StructuredData />
                  {children}
                </MaterialTypesProvider>
              </SiteSettingsProvider>
              <PushPrompt />
              <Sonner />
            </TooltipProvider>
          </AuthProvider>
        </Providers>
      </body>
    </html>
  );
}