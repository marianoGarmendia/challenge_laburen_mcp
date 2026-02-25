Solo necesitás autenticarte:                                                                     
  # Desde la carpeta mcp/                                                                       
  wrangler login  

  Abre el navegador, autorizás con tu cuenta de Cloudflare, y listo.

  Después el flujo es:

  # 1. Subir los secrets
  wrangler secret put SUPABASE_URL
  wrangler secret put SUPABASE_SERVICE_ROLE_KEY

  # 2. Deploy
  wrangler deploy

  Eso solo crea automáticamente el Worker en tu cuenta con la URL:
  https://laburen-mcp-server.<tu-subdominio>.workers.dev

  El nombre viene del wrangler.toml:
  name = "laburen-mcp-server"

  ---
  El plan completo desde cero:

  cd mcp/
  npm install
  wrangler login        # autenticás una sola vez
  wrangler secret put SUPABASE_URL
  wrangler secret put SUPABASE_SERVICE_ROLE_KEY
  wrangler deploy       # sube el Worker a Cloudflare

  Para desarrollo local antes de deployar:
  # Crear mcp/.dev.vars con las keys
  wrangler dev          # Worker corriendo en localhost:8787