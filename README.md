# Laburen MCP Server

**Repositorio:** [github.com/marianoGarmendia/challenge_laburen_mcp](https://github.com/marianoGarmendia/challenge_laburen_mcp)

Servidor MCP (Model Context Protocol) para el agente de ventas de **Laburen**, desplegado en **Cloudflare Workers**.

Expone las herramientas que el agente de IA usa para consultar el catálogo, gestionar carritos y etiquetar conversaciones en Chatwoot.

> **WhatsApp de prueba:** +5492215110794 — conectado a Chatwoot con el agente activo.

---

## ¿Qué hace el agente?

El agente actúa como asesor de ventas mayorista dentro de una conversación de WhatsApp. Cuando un cliente escribe, el agente:

1. Entiende qué tipo de prenda, talla o categoría busca
2. Consulta el catálogo en tiempo real (`list_products`, `get_product`)
3. Crea y gestiona un carrito por conversación (`add_to_cart`, `view_cart`, `update_cart`, `remove_from_cart`)
4. Confirma el pedido cuando el cliente lo aprueba explícitamente (`confirm_order`)
5. Etiqueta la conversación en Chatwoot según el resultado (`pedido_confirmado`, `derivar_humano`)

El estado del carrito se persiste en **Supabase**. Cada conversación de Chatwoot tiene su propio carrito identificado por `conversation_id`.

---

## Stack

| Capa | Tecnología |
|---|---|
| Runtime | Cloudflare Workers |
| Framework HTTP | Hono |
| Protocolo agente | MCP Streamable HTTP (`@modelcontextprotocol/sdk`) |
| Base de datos | Supabase (PostgreSQL) |
| Chat / CRM | Chatwoot |
| Canal de entrada | WhatsApp Cloud API |

---

## Desarrollo local



```bash
cd app/mcp
npm install
```


```bash
# app/mcp/.dev.vars
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...
CHATWOOT_BASE_URL=https://tu-chatwoot.com
CHATWOOT_API_TOKEN=tu_token
CHATWOOT_ACCOUNT_ID=1
```

Server local:

```bash
npx wrangler dev
# disponible en http://localhost:8787/mcp
```

> En local, Wrangler lee `.dev.vars` como si fueran secrets. En producción, los secrets se cargan con `wrangler secret put <NOMBRE>` y viven solo dentro de Cloudflare.

---

## Deploy

```bash
npx wrangler deploy
```

Los secrets de producción se configuran una sola vez:

```bash
wrangler secret put SUPABASE_URL
wrangler secret put SUPABASE_SERVICE_ROLE_KEY
wrangler secret put CHATWOOT_BASE_URL
wrangler secret put CHATWOOT_API_TOKEN
wrangler secret put CHATWOOT_ACCOUNT_ID
```

---

## Conexión con Chatwoot

El flujo completo es:

```
WhatsApp Cloud API → Chatwoot (webhook) → Agente LangGraph → MCP Server → Supabase
```

Chatwoot recibe los mensajes de WhatsApp y dispara un webhook al servidor del agente (`POST /webhook`). El agente procesa el mensaje, llama a las tools del MCP y responde. Chatwoot entrega la respuesta al cliente por WhatsApp.

Las labels (`pedido_confirmado`, `derivar_humano`) se deben crear previamente en **Settings → Labels** dentro de Chatwoot para que el agente pueda asignarlas.

---

## Problemas conocidos

### 1. Suscripción manual del webhook de WhatsApp Cloud API

Al conectar la **WhatsApp Cloud API** con la instancia de Chatwoot de Laburen, el proceso de verificación del webhook (que debería completarse automáticamente desde la UI de Chatwoot) no funcionó: la app en Meta no se suscribía sola a los eventos.

**Solución aplicada**: la suscripción se realizó de forma manual desde el panel de Meta for Developers, apuntando el webhook directamente al endpoint de Chatwoot y verificando el token a mano. Una vez hecho esto, el canal quedó operativo.

---

### 2. La conversación cambia a estado `open` al inicio y el bot deja de responder ⚠️

Al comenzar una conversación nueva (o en algunos casos durante la misma), Chatwoot cambia automáticamente el estado de la conversación a `open`. Cuando el estado es `open`, Chatwoot deja de rutear los mensajes entrantes al agente bot y el bot deja de responder.

**Causa probable**: la integración actual usa un `api_access_token` de usuario para las llamadas a la API de Chatwoot. Cuando ese token realiza cualquier acción sobre la conversación, Chatwoot puede registrarlo como intervención de un agente humano, cambiando el estado a `open` y desvinculando el bot.

**Estado**: sin resolver. Las alternativas exploradas incluyen restaurar el estado vía `PATCH /conversations/{id}` después de cada acción, pero no se encontró una solución estable. Puede estar relacionado con la configuración del Agent Bot en la instancia de Chatwoot de Laburen o con el tipo de token utilizado.
