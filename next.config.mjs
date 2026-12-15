/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  webpack: (config, { isServer }) => {
    if (isServer) {
      const externals = config.externals;
      config.externals = [
        ...(Array.isArray(externals) ? externals : externals ? [externals] : []),
        "node:sqlite",
      ];
    }
    return config;
  },
};

export default nextConfig;
