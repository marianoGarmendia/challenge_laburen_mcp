# Issues conocidos

---

## Issue #1 — Suscripción manual del webhook de WhatsApp Cloud API

**Estado**: Resuelto (workaround manual)
**Área**: Integración Meta → Chatwoot

### Descripción

Al conectar la WhatsApp Cloud API con la instancia de Chatwoot de Laburen, el proceso de verificación del webhook (que debería completarse automáticamente desde la UI de Chatwoot) no funcionó: la app en Meta no se suscribía sola a los eventos.

### Solución aplicada

La suscripción se realizó de forma manual desde el panel de Meta for Developers, apuntando el webhook directamente al endpoint de Chatwoot y verificando el token a mano. Una vez hecho esto, el canal quedó operativo.

---

## Issue #2 — Conversación cambia a `open` automáticamente y el bot deja de responder

**Estado**: Sin resolver
**Área**: Integración Chatwoot → Agent Bot

### Descripción

Al iniciar una conversación nueva desde WhatsApp, el status cambia automáticamente de `pending` a `open` aproximadamente 3 segundos después del primer mensaje, sin ninguna acción del bot ni del usuario. A partir de ese cambio, el bot deja de recibir los mensajes siguientes y deja de responder.

### Secuencia observada en los eventos de Chatwoot

```
12:55:58  conversation_created        → status: pending
12:55:58  message_created "Hola"      → status: pending
12:56:01  conversation_status_changed → pending → open   ← automático, 3 seg después
12:56:07  bot responde correctamente  → status: open (aún llega el primero)
```

El cambio ocurre 3 segundos después del mensaje entrante y 6 segundos **antes** de que el bot responda. No es causado por el bot: es Chatwoot quien lo dispara solo.

### Causa raíz

En Chatwoot, el Agent Bot **solo recibe el webhook cuando la conversación está en `pending`**. Cuando el status pasa a `open`, los mensajes se rutean a agentes humanos y el bot queda excluido del flujo. Por eso el primer mensaje funciona (llega mientras está en `pending`) pero los siguientes son ignorados por el bot.

Se ha reportado el mismo error varias veces en una version de chatwoot: 
https://github.com/chatwoot/chatwoot/issues/12754

El cambio automático de status es causado por una de estas dos configuraciones en Chatwoot:

**A) Automation rule** (`Settings → Automation`)
Puede existir una regla con evento `Conversation Created` o `Message Created` y acción `Assign a Status → Open`. ( revisado - no hay automatizacion)

**B) Auto Assignment en el inbox** (`Settings → Inboxes → [inbox] → Settings`)
Si `Enable auto assignment` está activo, Chatwoot asigna agentes automáticamente y cambia el status a `open`. (desactivado - persiste el problema )

### Solución que intenté pero no funciona

1. Revise `Settings → Automation` 
2. Revisé `Settings → Inboxes → [Laburen challenge] → Settings` y deshabilité `Auto Assignment`.

Con el Agent Bot activo, las conversaciones deben permanecer en `pending` hasta que el bot decida hacer el handoff explícito (`derivar_humano`).

### Workaround actual

Ninguno. El bot responde al primer mensaje pero no a los siguientes.
