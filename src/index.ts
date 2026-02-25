import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";

// ── Environment bindings (Cloudflare Workers) ──────────────────────────────

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  CHATWOOT_BASE_URL: string;
  CHATWOOT_API_TOKEN: string;
  CHATWOOT_ACCOUNT_ID: string;
}

// ── Shared product type ────────────────────────────────────────────────────

interface Product {
  id:          string;
  tipo_prenda: string;
  talla:       string;
  color:       string;
  stock:       number;
  precio_50:   number;
  precio_100:  number;
  precio_200:  number;
  disponible:  boolean;
  categoria:   string;
  descripcion: string | null;
}

const label = (p: Pick<Product, "tipo_prenda" | "color" | "talla">) =>
  `${p.tipo_prenda} ${p.color} T.${p.talla}`;

// ── MCP tool result helpers ────────────────────────────────────────────────

const ok  = (text: string) => ({ content: [{ type: "text" as const, text }] });
const err = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true as const });

// ── Cart total helper ──────────────────────────────────────────────────────

async function recalcTotal(db: SupabaseClient, cartId: string): Promise<void> {
  const { data } = await db
    .from("cart_items")
    .select("qty, precio_unit")
    .eq("cart_id", cartId);

  const total = (data ?? []).reduce(
    (sum, item) => sum + item.qty * Number(item.precio_unit),
    0
  );

  await db.from("carts").update({ total }).eq("id", cartId);
}

// ── Build MCP server ───────────────────────────────────────────────────────

function buildMcpServer(db: SupabaseClient, env: Env): McpServer {
  const server = new McpServer({ name: "laburen-sales-mcp", version: "1.0.0" });

  // ── list_products ──────────────────────────────────────────────────────

  server.registerTool(
    "list_products",
    {
      description: "List available products. Optionally filter by keyword, garment type, category, size or minimum stock.",
      inputSchema: {
        query:       z.string().optional().describe("Keyword to search in color or descripcion (free text)"),
        tipo_prenda: z.string().optional().describe("Filter by garment type: Pantalón, Camiseta, Falda, Sudadera, Chaqueta, Camisa"),
        categoria:   z.enum(["Deportivo", "Casual", "Formal"]).optional().describe("Filter by category"),
        talla:       z.enum(["S", "M", "L", "XL", "XXL"]).optional().describe("Filter by size"),
        stock_min:   z.number().int().min(1).optional().describe("Minimum stock quantity required"),
        limit:       z.number().int().min(1).max(50).optional().describe("Max results (default 10)"),
      },
    },
    async ({ query, tipo_prenda, categoria, talla, stock_min, limit = 10 }) => {
      let q = db
        .from("products")
        .select("id, tipo_prenda, talla, color, precio_50, precio_100, precio_200, stock, categoria, descripcion")
        .eq("disponible", true)
        .gt("stock", 0)
        .limit(limit);

      if (query)       q = q.or(`color.ilike.%${query}%,descripcion.ilike.%${query}%`);
      if (tipo_prenda) q = q.ilike("tipo_prenda", `%${tipo_prenda}%`);
      if (categoria)   q = q.eq("categoria", categoria);
      if (talla)       q = q.eq("talla", talla);
      if (stock_min)   q = q.gte("stock", stock_min);

      const { data, error } = await q;
      if (error) return err(`Error fetching products: ${error.message}`);
      if (!data?.length) return ok("No products found matching your search.");
      return ok(JSON.stringify(data, null, 2));
    }
  );

  // ── get_product ────────────────────────────────────────────────────────

  server.registerTool(
    "get_product",
    {
      description: "Get full details of a specific product by its ID.",
      inputSchema: {
        product_id: z.string().describe("The product ID (e.g. '001')"),
      },
    },
    async ({ product_id }) => {
      const { data, error } = await db
        .from("products")
        .select("id, tipo_prenda, talla, color, precio_50, precio_100, precio_200, stock, categoria, descripcion, disponible")
        .eq("id", product_id)
        .single();

      if (error) return err(`Product not found: ${error.message}`);
      return ok(JSON.stringify(data, null, 2));
    }
  );

  // ── create_cart ────────────────────────────────────────────────────────

  server.registerTool(
    "create_cart",
    {
      description: "Create a new shopping cart for a conversation, or return the existing one.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
      },
    },
    async ({ conversation_id }) => {
      const { data: existing } = await db
        .from("carts")
        .select("id, conversation_id, created_at, updated_at")
        .eq("conversation_id", conversation_id)
        .maybeSingle();

      if (existing) return ok(JSON.stringify(existing, null, 2));

      const { data, error } = await db
        .from("carts")
        .insert({ conversation_id })
        .select()
        .single();

      if (error) return err(`Error creating cart: ${error.message}`);
      return ok(JSON.stringify(data, null, 2));
    }
  );

  // ── add_to_cart ────────────────────────────────────────────────────────

  server.registerTool(
    "add_to_cart",
    {
      description: "Add a product to the cart. If it already exists, the quantity is replaced.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
        product_id:      z.string().describe("The product ID (e.g. '001')"),
        qty:             z.number().int().min(1).optional().describe("Quantity (default 1)"),
      },
    },
    async ({ conversation_id, product_id, qty = 1 }) => {
      let { data: cart } = await db
        .from("carts")
        .select("id")
        .eq("conversation_id", conversation_id)
        .maybeSingle();

      if (!cart) {
        const { data: newCart, error: cartErr } = await db
          .from("carts")
          .insert({ conversation_id })
          .select("id")
          .single();
        if (cartErr) return err(`Error creating cart: ${cartErr.message}`);
        cart = newCart;
      }

      const { data: product, error: prodErr } = await db
        .from("products")
        .select("tipo_prenda, talla, color, stock, precio_50")
        .eq("id", product_id)
        .single();

      if (prodErr || !product) return err("Product not found.");
      if (product.stock < qty)
        return err(`Insufficient stock. Available: ${product.stock} unit(s).`);

      const { error } = await db
        .from("cart_items")
        .upsert(
          { cart_id: cart.id, product_id, qty, precio_unit: product.precio_50 },
          { onConflict: "cart_id,product_id" }
        );

      if (error) return err(`Error adding item to cart: ${error.message}`);
      await recalcTotal(db, cart.id);
      return ok(`Added ${qty}x "${label(product)}" to the cart.`);
    }
  );

  // ── view_cart ──────────────────────────────────────────────────────────

  server.registerTool(
    "view_cart",
    {
      description: "View all items in the shopping cart with prices and totals.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
      },
    },
    async ({ conversation_id }) => {
      const { data: cart } = await db
        .from("carts")
        .select("id, total")
        .eq("conversation_id", conversation_id)
        .maybeSingle();

      if (!cart) return ok("No cart found for this conversation.");

      const { data, error } = await db
        .from("cart_items")
        .select("id, qty, precio_unit, products (id, tipo_prenda, talla, color)")
        .eq("cart_id", cart.id);

      if (error) return err(`Error fetching cart: ${error.message}`);
      if (!data?.length) return ok("The cart is empty.");

      const items = (
        data as unknown as Array<{
          id: string;
          qty: number;
          precio_unit: number;
          products: Pick<Product, "id" | "tipo_prenda" | "talla" | "color">;
        }>
      ).map((item) => ({
        cart_item_id: item.id,
        product_id:   item.products.id,
        producto:     label(item.products),
        precio_unit:  Number(item.precio_unit),
        qty:          item.qty,
        subtotal:     (Number(item.precio_unit) * item.qty).toFixed(2),
      }));

      return ok(JSON.stringify({ items, total: Number(cart.total).toFixed(2) }, null, 2));
    }
  );

  // ── update_cart ────────────────────────────────────────────────────────

  server.registerTool(
    "update_cart",
    {
      description: "Update the quantity of a product already in the cart.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
        product_id:      z.string().describe("The product ID"),
        qty:             z.number().int().min(1).describe("The new quantity"),
      },
    },
    async ({ conversation_id, product_id, qty }) => {
      const { data: cart } = await db
        .from("carts")
        .select("id")
        .eq("conversation_id", conversation_id)
        .maybeSingle();

      if (!cart) return err("No cart found for this conversation.");

      const { data: product } = await db
        .from("products")
        .select("tipo_prenda, talla, color, stock")
        .eq("id", product_id)
        .single();

      if (!product) return err("Product not found.");
      if (product.stock < qty)
        return err(`Insufficient stock. Available: ${product.stock} unit(s).`);

      const { error } = await db
        .from("cart_items")
        .update({ qty })
        .eq("cart_id", cart.id)
        .eq("product_id", product_id);

      if (error) return err(`Error updating cart item: ${error.message}`);
      await recalcTotal(db, cart.id);
      return ok(`Quantity for "${label(product)}" updated to ${qty}.`);
    }
  );

  // ── remove_from_cart ───────────────────────────────────────────────────

  server.registerTool(
    "remove_from_cart",
    {
      description: "Remove a product from the shopping cart.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
        product_id:      z.string().describe("The product ID to remove"),
      },
    },
    async ({ conversation_id, product_id }) => {
      const { data: cart } = await db
        .from("carts")
        .select("id")
        .eq("conversation_id", conversation_id)
        .maybeSingle();

      if (!cart) return err("No cart found for this conversation.");

      const { data: product } = await db
        .from("products")
        .select("tipo_prenda, talla, color")
        .eq("id", product_id)
        .single();

      const { error } = await db
        .from("cart_items")
        .delete()
        .eq("cart_id", cart.id)
        .eq("product_id", product_id);

      if (error) return err(`Error removing item: ${error.message}`);
      await recalcTotal(db, cart.id);
      return ok(`"${product ? label(product) : product_id}" removed from the cart.`);
    }
  );

  // ── reopen_cart ────────────────────────────────────────────────────────

  server.registerTool(
    "reopen_cart",
    {
      description: "Reopen a previously confirmed cart so items can be added or modified. Use when the customer wants to change their order after confirming.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
      },
    },
    async ({ conversation_id }) => {
      const { data: cart, error: cartErr } = await db
        .from("carts")
        .select("id, confirmed")
        .eq("conversation_id", conversation_id)
        .maybeSingle();

      if (cartErr) return err(`Error looking up cart: ${cartErr.message}`);
      if (!cart) return err(`No cart found for conversation_id: ${conversation_id}`);
      if (!cart.confirmed) return ok("Cart is already open.");

      const { error } = await db
        .from("carts")
        .update({ confirmed: false, confirmed_at: null })
        .eq("id", cart.id);

      if (error) return err(`Error reopening cart: ${error.message}`);
      return ok("Cart reopened. Items can now be added or modified.");
    }
  );

  // ── confirm_order ──────────────────────────────────────────────────────

  server.registerTool(
    "confirm_order",
    {
      description: "Mark the cart as a confirmed order after the customer explicitly agrees to purchase.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
      },
    },
    async ({ conversation_id }) => {
      const { data: cart, error: cartErr } = await db
        .from("carts")
        .select("id, confirmed")
        .eq("conversation_id", conversation_id)
        .maybeSingle();

      if (cartErr) return err(`Error looking up cart: ${cartErr.message}`);
      if (!cart) return err(`No cart found for conversation_id: ${conversation_id}`);
      if (cart.confirmed) return ok("This order was already confirmed.");

      const { data: items } = await db
        .from("cart_items")
        .select("id")
        .eq("cart_id", cart.id);

      if (!items?.length) return err("Cannot confirm an empty cart.");

      const { data: updated, error: updateErr } = await db
        .from("carts")
        .update({ confirmed: true, confirmed_at: new Date().toISOString() })
        .eq("id", cart.id)
        .select("id, confirmed, confirmed_at")
        .single();

      if (updateErr) return err(`Error confirming order: ${updateErr.message}`);
      if (!updated?.confirmed) return err("Update ran but confirmed is still false. Check DB permissions.");
      return ok("Order confirmed successfully. The customer's purchase has been registered.");
    }
  );

  // ── add_conversation_labels ────────────────────────────────────────────

  server.registerTool(
    "add_conversation_labels",
    {
      description:
        "Add one or more labels to a Chatwoot conversation without overwriting existing ones. " +
        "Use label 'pedido_confirmado' right after confirm_order succeeds. " +
        "Use label 'derivar_humano' when the customer explicitly asks to speak with a human agent.",
      inputSchema: {
        conversation_id: z.string().describe("The Chatwoot conversation ID"),
        labels: z
          .array(z.string())
          .min(1)
          .describe("Labels to add, e.g. ['pedido_confirmado'] or ['derivar_humano']"),
      },
    },
    async ({ conversation_id, labels }) => {
      const base    = env.CHATWOOT_BASE_URL.replace(/\/$/, "");
      const token   = env.CHATWOOT_API_TOKEN;
      const account = env.CHATWOOT_ACCOUNT_ID;
      const url     = `${base}/api/v1/accounts/${account}/conversations/${conversation_id}/labels`;
      const headers = { "Content-Type": "application/json", api_access_token: token };

      // 1) GET current labels
      const getRes = await fetch(url, { headers });
      if (!getRes.ok) return err(`Chatwoot GET labels failed: ${getRes.status}`);
      const current = (await getRes.json()) as { payload?: string[] };
      const existing: string[] = current?.payload ?? [];

      // 2) Merge without duplicates
      const merged = Array.from(new Set([...existing, ...labels]));

      // 3) POST merged list
      const postRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ labels: merged }),
      });
      if (!postRes.ok) return err(`Chatwoot POST labels failed: ${postRes.status}`);
      const result = (await postRes.json()) as { payload?: string[] };
      return ok(`Labels set: ${JSON.stringify(result?.payload ?? merged)}`);
    }
  );

  return server;
}

// ── Hono app ───────────────────────────────────────────────────────────────

const app = new Hono<{ Bindings: Env }>();

app.use("*", cors());

app.get("/health", (c) => c.json({ status: "ok", name: "laburen-mcp-server" }));

app.all("/mcp", async (c) => {
  const db = createClient(c.env.SUPABASE_URL, c.env.SUPABASE_SERVICE_ROLE_KEY);

  const server = buildMcpServer(db, c.env);

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  await server.connect(transport);

  return transport.handleRequest(c.req.raw);
});

export default app;
