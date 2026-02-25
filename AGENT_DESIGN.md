# Diseño del Agente de IA — Laburen Sales Bot

## Endpoints / Herramientas MCP

| Tool | Acción |
|---|---|
| `list_products` | Buscar productos con filtros (tipo, talla, color, categoría, stock mínimo) |
| `get_product` | Detalle completo de un producto por ID |
| `create_cart` | Crear o recuperar el carrito de la conversación |
| `add_to_cart` | Agregar un producto al carrito (upsert por `product_id`) |
| `view_cart` | Ver ítems, subtotales y total del carrito |
| `update_cart` | Cambiar la cantidad de un ítem ya en el carrito |
| `remove_from_cart` | Quitar un ítem del carrito |
| `reopen_cart` | Reabrir un pedido confirmado para modificarlo |
| `confirm_order` | Registrar el pedido como confirmado |
| `add_conversation_labels` | Etiquetar la conversación en Chatwoot (`pedido_confirmado`, `derivar_humano`) |

Transporte: **MCP Streamable HTTP** sobre Cloudflare Workers
Autenticación: `SUPABASE_SERVICE_ROLE_KEY` (DB) · `CHATWOOT_API_TOKEN` (labels)

---

## Diagrama de flujo — Interacción del agente

```mermaid
flowchart TD
    A([Cliente envía mensaje]) --> B[Webhook recibe\nmessage_created · type=incoming]
    B --> C[LangGraph Agent\ninyecta conversation_id]

    C --> D{¿Qué necesita\nel cliente?}

    %% ── Exploración ──────────────────────────────────────────
    D -->|Explorar catálogo| E[list_products\ncon filtros opcionales]
    E --> F[Agente presenta productos\ntipo · talla · stock · precio×50]
    F --> G{¿El cliente quiere\nagregar algo?}
    G -->|No, sigue explorando| E
    G -->|Sí| H

    %% ── Carrito ──────────────────────────────────────────────
    H[create_cart\nobtener o crear carrito] --> I[add_to_cart\nproduct_id · qty]
    I --> J[view_cart\nmostrar ítems y total]
    J --> K{¿El cliente quiere\ncambiar el carrito?}

    %% ── Edición EXTRA ────────────────────────────────────────
    K -->|Cambiar cantidad| L[update_cart\nnueva qty total]
    K -->|Quitar producto| M[remove_from_cart]
    K -->|Agregar otro producto| E
    L --> J
    M --> J

    %% ── Confirmación ─────────────────────────────────────────
    K -->|Confirmar pedido| N[Agente muestra resumen\n¿Confirmás tu pedido?]
    N --> O{Respuesta\ndel cliente}
    O -->|No / cambios| K
    O -->|Sí| P[confirm_order]
    P --> Q[add_conversation_labels\npedido_confirmado]
    Q --> R([Mensaje de cierre\nEl equipo se contactará pronto])

    %% ── Derivación ───────────────────────────────────────────
    D -->|Pide hablar\ncon un humano| S[add_conversation_labels\nderivar_humano]
    S --> T([Agente avisa que\nun asesor lo contactará])

    %% ── Pedido ya confirmado ─────────────────────────────────
    D -->|Quiere modificar\npedido confirmado| U[reopen_cart]
    U --> J
```

### Notas de diseño

- **Estado persistido en Supabase**: cada `conversation_id` de Chatwoot tiene exactamente un carrito (`carts`) con sus ítems (`cart_items`). El agente retoma el estado en cualquier mensaje sin necesidad de que el cliente repita nada.
- **Sin datos personales**: el agente nunca solicita nombre, dirección ni forma de pago. Eso lo gestiona el equipo de ventas fuera del chat.
- **Etiquetado silencioso**: `add_conversation_labels` se ejecuta sin mencionárselo al cliente; sirve para que el equipo filtre conversaciones desde el panel de Chatwoot.
- **Memoria de sesión**: LangGraph `MemorySaver` mantiene el hilo de mensajes por `thread_id = conversation_id`, lo que permite contexto completo dentro de la conversación.
