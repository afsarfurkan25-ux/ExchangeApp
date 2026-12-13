import * as bcrypt from 'bcryptjs';

export const validateEmail = (email: string): boolean => {
    const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return re.test(email.trim());
};

/**
 * PostgreSQL pgcrypto crypt() fonksiyonu Blowfish doğrulamasında yalnızca $2a$ önekini tanır
 * ($2b$ önekinde geleneksel DES'e düşüp şifreyi yanlış sayar). bcryptjs v3 $2b$ ürettiği için
 * birebir aynı algoritma/tuz yapısına sahip $2a$ önekine normalize ediyoruz.
 */
export const hashPasswordBcrypt = async (password: string, rounds = 10): Promise<string> => {
    const rawHash = await bcrypt.hash(password, rounds);
    return rawHash.replace(/^\$2[by]\$/, '$2a$');
};

export const validatePasswordStrength = (password: string): { isValid: boolean; message: string } => {
    if (!password) {
        return { isValid: false, message: 'Şifre alanı boş bırakılamaz.' };
    }
    if (password.length < 8) {
        return { isValid: false, message: 'Şifre en az 8 karakter olmalıdır.' };
    }
    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    const hasNumber = /\d/.test(password);

    if (!hasUpper || !hasLower || !hasNumber) {
        return { isValid: false, message: 'Şifre en az bir büyük harf, bir küçük harf ve bir rakam içermelidir.' };
    }
    return { isValid: true, message: 'Geçerli' };
};
