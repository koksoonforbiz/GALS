import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';

// Satisfies CreateUserSchema's PASSWORD_COMPLEXITY (12+ chars, upper,
// lower, digit, special) — the checklist hardening tightened it from the
// old password123 these fixtures were written against.
const TEST_PASSWORD = 'Test-Passw0rd!';

describe('Auth Integration', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
  }, 30000);

  afterEach(async () => {
    await cleanDatabase(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /api/auth/register', () => {
    it('should register a new user and return accessToken + user', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({
          email: 'test@example.com',
          password: TEST_PASSWORD,
          termsAccepted: true,
          name: 'Test User',
          role: 'student',
        })
        .expect(201);

      expect(res.body).toHaveProperty('accessToken');
      expect(res.body.user).toMatchObject({
        email: 'test@example.com',
        name: 'Test User',
        role: 'student',
      });
      expect(res.body.user).not.toHaveProperty('passwordHash');
    });

    it('should reject duplicate email with 409', async () => {
      const payload = {
        email: 'dup@example.com',
        password: TEST_PASSWORD,
        termsAccepted: true,
        name: 'User One',
        role: 'student',
      };
      await request(app.getHttpServer()).post('/api/auth/register').send(payload).expect(201);

      const res = await request(app.getHttpServer())
        .post('/api/auth/register')
        .send(payload)
        .expect(409);

      expect(res.body.statusCode).toBe(409);
    });

    it('should reject invalid payload with 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({ email: 'bad' })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
    });
  });

  describe('password policy at sign-in', () => {
    it('a correct password below the policy signs in but forces a change; a compliant one does not', async () => {
      const bcrypt = await import('bcryptjs');
      const weak = await prisma.user.create({
        data: {
          email: 'weak-legacy@test.com',
          name: 'Weak legacy',
          role: 'student',
          passwordHash: await bcrypt.hash('Abcdef12', 4),
          passwordChangedAt: new Date(),
        },
      });
      const res = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ identifier: 'weak-legacy@test.com', password: 'Abcdef12' })
        .expect(201);
      expect(res.body.user.mustChangePassword).toBe(true);
      const after = await prisma.user.findUnique({ where: { id: weak.id } });
      expect(after?.isTemporaryPassword).toBe(true);

      await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({
          email: 'strong@test.com',
          password: 'Strong-Pass-123',
          termsAccepted: true,
          name: 'S',
          role: 'student',
        })
        .expect(201);
      const ok = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ identifier: 'strong@test.com', password: 'Strong-Pass-123' })
        .expect(201);
      expect(ok.body.user.mustChangePassword).toBe(false);
    });
  });

  describe('POST /api/auth/login', () => {
    it('should login with correct credentials', async () => {
      await request(app.getHttpServer()).post('/api/auth/register').send({
        email: 'login@example.com',
        password: TEST_PASSWORD,
        termsAccepted: true,
        name: 'Login User',
        role: 'student',
      });

      const res = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: 'login@example.com', password: TEST_PASSWORD })
        .expect(201);

      expect(res.body).toHaveProperty('accessToken');
      expect(res.body.user.email).toBe('login@example.com');
    });

    it('should reject wrong password with 401', async () => {
      await request(app.getHttpServer()).post('/api/auth/register').send({
        email: 'wrong@example.com',
        password: TEST_PASSWORD,
        termsAccepted: true,
        name: 'User',
        role: 'student',
      });

      await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: 'wrong@example.com', password: 'wrongpass' })
        .expect(401);
    });

    it('should reject non-existent email with 401', async () => {
      await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: 'nobody@example.com', password: TEST_PASSWORD })
        .expect(401);
    });
  });

  describe('sign-in sessions (sign-out and one device at a time)', () => {
    async function registerStudent(email: string) {
      await request(app.getHttpServer()).post('/api/auth/register').send({
        email,
        password: TEST_PASSWORD,
        termsAccepted: true,
        name: 'Session User',
        role: 'student',
      });
    }
    const signIn = async (email: string) =>
      (
        await request(app.getHttpServer())
          .post('/api/auth/login')
          .send({ email, password: TEST_PASSWORD })
          .expect(201)
      ).body.accessToken as string;
    const me = (token: string) =>
      request(app.getHttpServer()).get('/api/auth/me').set('Authorization', `Bearer ${token}`);

    it('a signed-out token stops working at once', async () => {
      await registerStudent('signout@example.com');
      const token = await signIn('signout@example.com');
      await me(token).expect(200);
      await request(app.getHttpServer())
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(201);
      const res = await me(token).expect(401);
      expect(res.body.code).toBe('SESSION_ENDED');
    });

    it("a student's new sign-in ends the session on the other device", async () => {
      await registerStudent('twodevices@example.com');
      const first = await signIn('twodevices@example.com');
      const second = await signIn('twodevices@example.com');
      const res = await me(first).expect(401);
      expect(res.body.code).toBe('SESSION_REPLACED');
      await me(second).expect(200);
      expect((await me(second)).body).not.toHaveProperty('sid');
    });
  });
});
