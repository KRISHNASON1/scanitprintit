import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    const releases = 'https://github.com/prince-yadav810/scanitprintit/releases/download';
    const devInstaller = releases + '/dev-agent-1.1.16/ScanItPrintIt-Agent-Dev-Setup-1.1.16.exe';
    return [
      { source: '/download/windows', destination: 'https://apps.microsoft.com/detail/9P2PV7V9S1TF', permanent: false },
      { source: '/ScanItPrintIt-Agent-Setup.exe', destination: devInstaller, permanent: false },
      { source: '/download/windows/dev', destination: devInstaller, permanent: false },
      ...(process.env.PRINT_BUILD_TARGET === 'cloudflare' ? [
        { source: '/updates/:asset*', destination: 'https://scanitprintit.vercel.app/updates/:asset*', permanent: false },
        { source: '/ScanItPrintIt-Agent-Portable.exe', destination: 'https://scanitprintit.vercel.app/ScanItPrintIt-Agent-Portable.exe', permanent: false },
      ] : []),
    ];
  },
  async headers() {
    const privatePaths = ['/login', '/sales/:path*', '/owner/:path*', '/admin/:path*', '/s/:path*', '/o/:path*', '/api/:path*'];
    return [{ source: '/:path*', headers: [
      { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
    ] }, ...privatePaths.map(source => ({
      source,
      headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, nosnippet' }],
    }))];
  },
};

export default nextConfig;
