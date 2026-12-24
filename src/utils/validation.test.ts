import { describe, it, expect } from 'vitest';
import * as bcrypt from 'bcryptjs';
import { validateEmail, validatePasswordStrength, hashPasswordBcrypt } from './validation';

describe('Validation & Bcrypt Güvenlik Doğrulamaları', () => {
    it('should validate correct email addresses', () => {
        expect(validateEmail('test@test.com')).toBe(true);
        expect(validateEmail('admin@kurmatik.local')).toBe(true);
        expect(validateEmail('invalid-email')).toBe(false);
    });

    it('should validate password strength including Turkish uppercase/lowercase characters and 72-byte bcrypt ceiling', () => {
        expect(validatePasswordStrength('').isValid).toBe(false);
        expect(validatePasswordStrength('weak').isValid).toBe(false);
        expect(validatePasswordStrength('JustLetters').isValid).toBe(false);
        expect(validatePasswordStrength('StrongPass1!').isValid).toBe(true);
        // Türkçe büyük/küçük harfler (Ş, İ, Ğ, Ü, Ö, Ç, ı) geçerli sayılmalı
        expect(validatePasswordStrength('Şifremiz2026').isValid).toBe(true);
        expect(validatePasswordStrength('İzmirşığ12').isValid).toBe(true);
        // 72 baytı aşan şifreler Bcrypt sessiz kırpma riskine karşı reddedilmeli
        expect(validatePasswordStrength('A1a' + 'x'.repeat(75)).isValid).toBe(false);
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
