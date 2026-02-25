import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";

// ── Env bindings (Cloudflare Workers) ────────────────────────────────────────

export interface Env {}

// ── Tipos ─────────────────────────────────────────────────────────────────────

interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  stock: number;
}

interface CartItem {
  productId: string;
  name: string;
  unitPrice: number;
  qty: number;
  subtotal: number;
}

interface Cart {
  id: string;
  conversationId: string;
  items: CartItem[];
  total: number;
  createdAt: string;
  updatedAt: string;
}

// ── Datos hardcodeados (reemplazar con Supabase más adelante) ─────────────────

const PRODUCTS: Product[] = [
  {
    id: "prod-001",
    name: "Laptop Pro 15",
    description:
      "Laptop de alto rendimiento con procesador M3, 16GB RAM, 512GB SSD",
    price: 1299.99,
    stock: 8,
  },
  {
    id: "prod-002",
    name: "Mouse Inalámbrico Ergonómico",
    description:
      "Mouse inalámbrico con diseño ergonómico, 6 botones, batería de larga duración",
    price: 34.99,
    stock: 25,
  },
  {
    id: "prod-003",
    name: "Teclado Mecánico RGB",
    description:
      "Teclado mecánico con switches azules, retroiluminación RGB, layout español",
    price: 89.99,
    stock: 15,
  },
  {
    id: "prod-004",
    name: 'Monitor 27" 4K',
    description:
      "Monitor 4K UHD, 144Hz, panel IPS, HDR400, compatible con VESA",
    price: 449.99,
    stock: 5,
  },
  {
    id: "prod-005",
    name: "Auriculares Noise Cancelling",
    description:
      "Auriculares over-ear con cancelación de ruido activa, 30hs de batería, micrófono integrado",
    price: 199.99,
    stock: 12,
  },
];

// Almacenamiento en memoria de carritos
// ⚠️ IMPORTANTE: En Cloudflare Workers esto se resetea entre requests.
// Cuando conectes Supabase, esto se reemplaza por queries a la DB.
const CARTS = new Map<string, Cart>();

// ── Helpers ───────────────────────────────────────────────────────────────────

const ok = (text: string) => ({
  content: [{ type: "text" as const, text }],
});

const err = (text: string) => ({
  content: [{ type: "text" as const, text }],
  isError: true as const,
});

function generateId(): string {
  return crypto.randomUUID();
}

function now(): string {
  return new Date().toISOString();
}

function recalcCart(cart: Cart): Cart {
  const total = cart.items.reduce((acc, item) => acc + item.subtotal, 0);
  return { ...cart, total: parseFloat(total.toFixed(2)) };
}

// ── Build MCP server ──────────────────────────────────────────────────────────

function buildMcpServer(): McpServer {
  const server = new McpServer({
    name: "ecommerce-mcp",
    version: "1.0.0",
  });

  // ─── list_products ──────────────────────────────────────────────────────────

  server.registerTool(
    "list_products",
    {
      description:
        "Lista los productos disponibles en la tienda. Opcionalmente filtra por nombre o descripción. " +
        "Retorna id, nombre, descripción, precio y stock de cada producto.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Texto para filtrar productos por nombre o descripción"),
      },
    },
    async ({ query }) => {
      let products = PRODUCTS.filter((p) => p.stock > 0);

      if (query) {
        const q = query.toLowerCase();
        products = products.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q),
        );
      }

      if (!products.length) {
        return ok("No se encontraron productos que coincidan con la búsqueda.");
      }

      return ok(JSON.stringify(products, null, 2));
    },
  );

  // ─── create_cart ────────────────────────────────────────────────────────────

  server.registerTool(
    "create_cart",
    {
      description:
        "Crea un nuevo carrito de compras para una conversación. " +
        "Si ya existe un carrito para esa conversación, lo retorna tal como está. " +
        "Retorna el id del carrito, los items actuales y el total.",
      inputSchema: {
        conversation_id: z
          .string()
          .describe(
            "ID único de la conversación. Se usa para asociar el carrito al usuario.",
          ),
        initial_items: z
          .array(
            z.object({
              product_id: z.string().describe("ID del producto"),
              qty: z.number().int().min(1).describe("Cantidad"),
            }),
          )
          .optional()
          .describe(
            "Items iniciales para agregar al carrito al momento de crearlo (opcional)",
          ),
      },
    },
    async ({ conversation_id, initial_items }) => {
      // Si ya existe un carrito para esta conversación, lo retorna
      const existingCart = CARTS.get(conversation_id);
      if (existingCart) {
        return ok(
          JSON.stringify(
            { message: "Carrito existente recuperado.", cart: existingCart },
            null,
            2,
          ),
        );
      }

      // Construir items iniciales si se pasaron
      const items: CartItem[] = [];

      if (initial_items?.length) {
        for (const { product_id, qty } of initial_items) {
          const product = PRODUCTS.find((p) => p.id === product_id);
          if (!product) return err(`Producto "${product_id}" no encontrado.`);
          if (product.stock < qty)
            return err(
              `Stock insuficiente para "${product.name}". Disponible: ${product.stock} unidad(es).`,
            );

          items.push({
            productId: product.id,
            name: product.name,
            unitPrice: product.price,
            qty,
            subtotal: parseFloat((product.price * qty).toFixed(2)),
          });
        }
      }

      const cart: Cart = {
        id: generateId(),
        conversationId: conversation_id,
        items,
        total: 0,
        createdAt: now(),
        updatedAt: now(),
      };

      const finalCart = recalcCart(cart);
      CARTS.set(conversation_id, finalCart);

      return ok(
        JSON.stringify(
          { message: "Carrito creado exitosamente.", cart: finalCart },
          null,
          2,
        ),
      );
    },
  );

  // ─── update_cart ────────────────────────────────────────────────────────────

  server.registerTool(
    "update_cart",
    {
      description:
        "Edita el carrito de compras de una conversación. Permite agregar productos, " +
        "cambiar cantidades o eliminar items (qty: 0 elimina el item). " +
        "Retorna el carrito actualizado con el nuevo total.",
      inputSchema: {
        conversation_id: z
          .string()
          .describe("ID de la conversación dueña del carrito"),
        updates: z
          .array(
            z.object({
              product_id: z.string().describe("ID del producto a modificar"),
              qty: z
                .number()
                .int()
                .min(0)
                .describe(
                  "Nueva cantidad. Usar 0 para eliminar el item del carrito.",
                ),
            }),
          )
          .describe("Lista de cambios a aplicar al carrito"),
      },
    },
    async ({ conversation_id, updates }) => {
      const cart = CARTS.get(conversation_id);
      if (!cart) {
        return err(
          `No existe un carrito para la conversación "${conversation_id}". Primero debe crearse con create_cart.`,
        );
      }

      const errors: string[] = [];

      for (const { product_id, qty } of updates) {
        const product = PRODUCTS.find((p) => p.id === product_id);
        if (!product) {
          errors.push(`Producto "${product_id}" no encontrado.`);
          continue;
        }

        if (qty === 0) {
          // Eliminar el item del carrito
          cart.items = cart.items.filter((i) => i.productId !== product_id);
          continue;
        }

        if (product.stock < qty) {
          errors.push(
            `Stock insuficiente para "${product.name}". Disponible: ${product.stock} unidad(es).`,
          );
          continue;
        }

        const existingIndex = cart.items.findIndex(
          (i) => i.productId === product_id,
        );

        const newItem: CartItem = {
          productId: product.id,
          name: product.name,
          unitPrice: product.price,
          qty,
          subtotal: parseFloat((product.price * qty).toFixed(2)),
        };

        if (existingIndex >= 0) {
          // Actualizar item existente
          cart.items[existingIndex] = newItem;
        } else {
          // Agregar nuevo item
          cart.items.push(newItem);
        }
      }

      if (errors.length > 0) {
        return err(`Errores al actualizar el carrito:\n${errors.join("\n")}`);
      }

      cart.updatedAt = now();
      const finalCart = recalcCart(cart);
      CARTS.set(conversation_id, finalCart);

      return ok(
        JSON.stringify(
          { message: "Carrito actualizado.", cart: finalCart },
          null,
          2,
        ),
      );
    },
  );

  return server;
}

// ── Hono app ──────────────────────────────────────────────────────────────────

const app = new Hono<{ Bindings: Env }>();

app.use("*", cors());

app.get("/health", (c) =>
  c.json({ status: "ok", name: "ecommerce-mcp", version: "1.0.0" }),
);

// Endpoint principal MCP — stateless, nueva instancia por request
app.all("/mcp", async (c) => {
  const server = buildMcpServer();

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless, correcto para Cloudflare Workers
  });

  await server.connect(transport);

  return transport.handleRequest(c.req.raw);
});

export default app;

/*
---                                                                                           
  El contexto: qué es MCP
                                                                                                  MCP (Model Context Protocol) es un protocolo estándar para que un LLM pueda llamar            
  herramientas externas. Funciona como una API, pero con un contrato específico: el modelo sabe
  cómo preguntar "qué herramientas tenés" y cómo invocarlas.

  Hay dos actores:
  - MCP Client → el agente/LLM que quiere usar herramientas
  - MCP Server → el proceso que expone esas herramientas

  ---
  buildMcpServer()

  const server = buildMcpServer();

  Esto crea el MCP Server — un objeto que sabe qué herramientas existen (list_products,
  add_to_cart, etc.) y cómo ejecutarlas. Pero en este momento no escucha nada, no tiene
  conexión, no sabe cómo recibir mensajes. Es solo la lógica pura.

  Analogía: es como instanciar un objeto con métodos, sin haberlo conectado a ninguna red       
  todavía.

  ---
  El transport

  const transport = new WebStandardStreamableHTTPServerTransport({ ... });

  El transport es la capa de comunicación — define cómo viajan los mensajes entre cliente y     
  servidor MCP.

  MCP es agnóstico al transporte. El mismo protocolo puede funcionar sobre:
  - stdio → para procesos locales (el cliente habla por stdin/stdout)
  - HTTP Streamable → para servidores remotos (este caso)
  - SSE → Server-Sent Events (versión anterior del protocolo)

  WebStandardStreamableHTTPServerTransport es específico para entornos que usan la Web Standard 
  API (como Cloudflare Workers, que no tiene Node.js HTTP nativo). Sabe cómo leer un Request y  
  escribir un Response usando fetch API estándar.

  sessionIdGenerator: undefined significa stateless — cada request es independiente, no hay     
  sesión persistente. Correcto para Workers donde cada invocación puede correr en un nodo       
  diferente del mundo.

  ---
  .connect(transport)

  await server.connect(transport);

  Aquí le decís al MCP Server: "comunicáte usando este transport". Los conectás entre sí. A     
  partir de este momento:

  Cliente MCP → HTTP Request → Transport → MCP Server → ejecuta herramienta → Transport → HTTP  
  Response → Cliente

  El server sabe procesar mensajes MCP (JSON-RPC por debajo). El transport sabe convertir HTTP ↔
   bytes. connect los une.

  ---
  transport.handleRequest(c.req.raw)

  return transport.handleRequest(c.req.raw);

  c.req.raw es el Request HTTP crudo que llegó al Worker (un objeto estándar de la Fetch API).

  handleRequest le pasa ese request al transport, que lo deserializa, se lo entrega al MCP      
  Server, este ejecuta la herramienta correspondiente, y devuelve un Response HTTP con el       
  resultado.

  Se retorna porque estás en Cloudflare Workers — el modelo de Workers es funcional:

  Request entrante → tu función → Response saliente

  No hay res.send() como en Express. Retornás el Response y Workers lo envía al cliente.        

  ---
  El flujo completo

  Cliente MCP (tu agente LangGraph)
          │
          │  POST /mcp  {"method": "tools/call", "params": {...}}
          ▼
    Cloudflare Worker (Hono)
          │
          ├─ crea MCP Server  (lógica de herramientas)
          ├─ crea Transport   (capa HTTP)
          ├─ connect()        (los une)
          │
          ▼
    transport.handleRequest(request)
          │
          ├─ parsea JSON-RPC
          ├─ llama al MCP Server → ejecuta tool → consulta Supabase
          ├─ serializa respuesta
          │
          ▼
    Response HTTP  {"result": [...productos...]}
          │
          ▼
    Cliente MCP recibe el resultado

  ---
  Por qué se crea todo en cada request

  Notás que buildMcpServer() y new Transport() se crean dentro del handler, no afuera. Eso es   
  porque Workers no tiene estado persistente entre requests — cada invocación es efímera. No    
  podés guardar cosas en memoria global de forma confiable. Por eso: stateless, todo se
  construye fresh en cada llamada.
*/
