import { describe, it, expect } from 'vitest';
import * as bcrypt from 'bcryptjs';
import { validateEmail, validatePasswordStrength, hashPasswordBcrypt } from './validation';

describe('Validation & Bcrypt Güvenlik Doğrulamaları', () => {
    it('should validate correct email addresses', () => {
        expect(validateEmail('test@test.com')).toBe(true);
        expect(validateEmail('admin@kurmatik.local')).toBe(true);
        expect(validateEmail('invalid-email')).toBe(false);
    });

    it('should validate password strength', () => {
        expect(validatePasswordStrength('').isValid).toBe(false);
        expect(validatePasswordStrength('weak').isValid).toBe(false);
        expect(validatePasswordStrength('JustLetters').isValid).toBe(false);
        expect(validatePasswordStrength('StrongPass1!').isValid).toBe(true);
    });

    it('should hash passwords with pgcrypto-compatible $2a$ bcrypt prefix and never leave plaintext', async () => {
        const raw = 'Afsar4545';
        const hash = await hashPasswordBcrypt(raw, 10);
        expect(hash).not.toBe(raw);
        expect(hash.startsWith('$2a$10$')).toBe(true);
        expect(await bcrypt.compare(raw, hash)).toBe(true);
        expect(await bcrypt.compare('YanlisSifre1', hash)).toBe(false);
    });
});
