declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
  }
}

declare module "*.js?raw&ne3xs" {
  const code: string;
  export default code;
  export const version: string;
  export const compressed: string;
  export const art: string;
  export const app: { prefix: string; version: string; style: string; fallback: string };
}

declare module "*.css?raw&ne3xs" {
  const code: string;
  export default code;
  export const version: string;
  export const compressed: string;
  export const art: string;
}
