declare module 'cloudflare:node' {
  export function httpServerHandler(server: import('node:http').Server): {
    fetch(request: Request, env: unknown): Promise<Response>;
  };
}
