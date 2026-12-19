// The app's default Prisma client must never inherit a project database in Jest.
process.env.DATABASE_URL = "postgresql://unused@127.0.0.1:1/unused";
process.env.FRONTEND_ORIGIN ??= "http://localhost:5173";
process.env.NODE_ENV ??= "test";
