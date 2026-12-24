const parseStrictPositiveInt = (value) => {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return value;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
    return parsed;
  }

  return null;
};

const parseStrictWholeXaf = (value) => parseStrictPositiveInt(value);

const normalizeMomoProvider = (rawProvider) => {
  if (rawProvider === undefined) return { valid: true, value: undefined };
  if (rawProvider === null) return { valid: true, value: null };
  if (typeof rawProvider !== 'string') return { valid: false, value: null };

  const cleaned = rawProvider.trim().toUpperCase();
  if (!cleaned) return { valid: true, value: null };

  if (cleaned === 'MTN' || cleaned === 'MTN_MOMO_CMR') {
    return { valid: true, value: 'MTN' };
  }
  if (cleaned === 'ORANGE' || cleaned === 'ORANGE_CMR' || cleaned === 'ORANGE_MOMO_CMR') {
    return { valid: true, value: 'ORANGE' };
  }

  return { valid: false, value: null };
};

const isValidCameroonMsisdn = (phone) => {
  if (!phone) return false;
  let cleanPhone = String(phone).replace(/\D/g, '');
  if (cleanPhone.startsWith('00237')) {
    cleanPhone = cleanPhone.slice(2);
  }
  if (cleanPhone.length === 9) {
    cleanPhone = `237${cleanPhone}`;
  }
  return /^237[26]\d{8}$/.test(cleanPhone);
};

module.exports = {
  parseStrictPositiveInt,
  parseStrictWholeXaf,
  normalizeMomoProvider,
  isValidCameroonMsisdn,
};
