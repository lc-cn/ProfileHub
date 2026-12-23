/** 是否运行在 Cloudflare Workers 上；Node 与 Vercel 上为 false */
export const isWorkers = globalThis.navigator?.userAgent === 'Cloudflare-Workers'
