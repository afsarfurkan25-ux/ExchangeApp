import { describe, it, expect } from 'vitest';
import * as bcrypt from 'bcryptjs';
import { validateEmail, validatePasswordStrength } from './validation';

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

    it('should hash passwords with bcrypt and never leave plaintext', async () => {
        const raw = 'Kuyumcu2026!';
        const hash = await bcrypt.hash(raw, 10);
        expect(hash).not.toBe(raw);
        expect(hash.startsWith('$2')).toBe(true);
        expect(await bcrypt.compare(raw, hash)).toBe(true);
        expect(await bcrypt.compare('YanlisSifre1', hash)).toBe(false);
    });
});
