export const validateEmail = (email: string): boolean => {
    const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return re.test(email.trim());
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
