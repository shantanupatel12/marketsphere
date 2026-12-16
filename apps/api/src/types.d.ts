// Express request augmentation: fields our middleware attaches.
import 'express';
declare module 'express-serve-static-core' {
  interface Request {
    id: string;
    user: { id: string; role: string; email?: string; fullName?: string; tokenVersion?: number; [k: string]: any };
    rawBody?: Buffer;
  }
}
