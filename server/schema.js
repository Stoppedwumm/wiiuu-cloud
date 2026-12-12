import { z } from "zod";
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const userSettings = z
  .object({
    volume: z.number().min(0).max(1).default(0.8),
    muted: z.boolean().default(false),
    language: z
      .enum([
        "AmericanEnglish",
        "BritishEnglish",
        "German",
        "French",
        "Spanish",
        "Italian",
        "Japanese",
        "Dutch",
        "Portuguese",
      ])
      .default("AmericanEnglish"),
    region: z.enum(["USA", "Europe", "Japan"]).default("Europe"),
    timezone: z
      .string()
      .refine((v) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: v });
          return true;
        } catch {
          return false;
        }
      })
      .default("Europe/Berlin"),
    deadzone: z.number().min(0.05).max(0.5).default(0.15),
    swapAB: z.boolean().default(false),
    swapXY: z.boolean().default(false),
    showControls: z.boolean().default(true),
  })
  .strict();
export const profile = z
  .object({
    cpu: z.number().min(1).max(64).default(4),
    ramMiB: z.number().int().min(2048).max(131072).default(6144),
    width: z.union([z.literal(1280), z.literal(1920)]).default(1280),
    fps: z.union([z.literal(30), z.literal(60)]).default(60),
    bitrateKbps: z.number().int().min(1000).max(30000).default(6000),
    resolutionScale: z.number().min(0.5).max(4).default(1),
    graphicsBackend: z.enum(["Vulkan", "OpenGl"]).default("Vulkan"),
    memoryManager: z
      .enum(["SoftwarePageTable", "HostMapped", "HostMappedUnsafe"])
      .default("HostMapped"),
    docked: z.boolean().default(true),
    vsync: z.boolean().default(true),
    ptc: z.boolean().default(true),
    shaderCache: z.boolean().default(true),
    textureRecompression: z.boolean().default(false),
    expandRam: z.boolean().default(false),
  })
  .strict();
// ROMs are passed as Docker bind sources and subprocess arguments, not shell
// commands. Keep common title punctuation while requiring one safe basename.
export const romFilename = z
  .string()
  .min(5)
  .max(255)
  .refine(
    (name) =>
      !name.startsWith(".") &&
      !/[\\/\x00-\x1f\x7f]/.test(name) &&
      [".nsp", ".xci", ".nro"].some((extension) =>
        name.toLowerCase().endsWith(extension),
      ),
    {
      message:
        "Use a single .nsp, .xci, or .nro filename without directory separators or control characters.",
    },
  );
export const game = z
  .object({
    title: z.string().min(1).max(120),
    description: z.string().max(800).default(""),
    rom: romFilename,
    enabled: z.boolean().default(true),
    accent: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .default("#8d7cff"),
    overrides: profile.partial().default({}),
  })
  .strict();
export const hostPolicy = z
  .object({
    cpu: z.number().min(1).max(256),
    ramMiB: z.number().int().min(2048).max(2097152),
    headroom: z.number().min(0.05).max(0.5).default(0.15),
    maxSessions: z.number().int().min(1).max(100).default(8),
    accepting: z.boolean().default(true),
    defaults: profile.default(() => profile.parse({})),
  })
  .strict();
export const input = z
  .object({
    buttons: z.array(z.boolean()).length(16),
    axes: z.array(z.number().finite().min(-1).max(1)).length(4),
  })
  .strict();
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
