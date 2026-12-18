import { defineConfig, Plugin, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

function apiDevPlugin(): Plugin {
  return {
    name: 'api-dev-middleware',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split('?')[0];
        if (!url || !url.startsWith('/api/')) {
          return next();
        }

        const customRes: any = res;
        customRes.status = (code: number) => {
          res.statusCode = code;
          return customRes;
        };
        customRes.json = (data: any) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(data));
          return customRes;
        };

        let body: any = null;
        if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
          const chunks: any[] = [];
          for await (const chunk of req) {
            chunks.push(chunk);
          }
          const raw = Buffer.concat(chunks).toString();
          try {
            body = raw ? JSON.parse(raw) : {};
          } catch {
            body = raw;
          }
        }
        (req as any).body = body;

        try {
          if (url.startsWith('/api/drivers/')) {
            const action = url.slice('/api/drivers/'.length).replace(/\/+$/, '');
            (req as any).query = { ...(req as any).query, action };
            const { default: handler } = await server.ssrLoadModule('./api/drivers.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/drivers') {
            const { default: handler } = await server.ssrLoadModule('./api/drivers.ts');
            return await handler(req, customRes);
          }
          if (url.startsWith('/api/customers/')) {
            const action = url.slice('/api/customers/'.length).replace(/\/+$/, '');
            (req as any).query = { ...(req as any).query, action };
            const { default: handler } = await server.ssrLoadModule('./api/customers.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/customers') {
            const { default: handler } = await server.ssrLoadModule('./api/customers.ts');
            return await handler(req, customRes);
          }
          if (url.startsWith('/api/admin/')) {
            const action = url.slice('/api/admin/'.length).replace(/\/+$/, '');
            (req as any).query = { ...(req as any).query, action };
            const { default: handler } = await server.ssrLoadModule('./api/admin.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/admin') {
            const { default: handler } = await server.ssrLoadModule('./api/admin.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/bookings') {
            const { default: handler } = await server.ssrLoadModule('./api/bookings.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/fares') {
            const { default: handler } = await server.ssrLoadModule('./api/fares.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/notifications') {
            const { default: handler } = await server.ssrLoadModule('./api/notifications.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/upload') {
            const { default: handler } = await server.ssrLoadModule('./api/upload.ts');
            return await handler(req, customRes);
          }
          if (url === '/api/health') {
            const { default: handler } = await server.ssrLoadModule('./api/health.ts');
            return await handler(req, customRes);
          }
          next();
        } catch (err: any) {
          console.error('[API Dev Middleware Error]', err);
          if (!res.writableEnded) {
            customRes.status(500).json({ error: err.message });
          }
        }
      });
    }
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  Object.assign(process.env, env);

  return {
    base: '/',
    envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
    plugins: [react(), apiDevPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 3000,
      host: true,
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom', 'react-router-dom'],
            'vendor-firebase': ['firebase/app', 'firebase/auth'],
            'vendor-icons': ['lucide-react'],
          },
        },
      },
    },
  };
});

