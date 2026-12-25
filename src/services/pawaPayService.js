const axios = require('axios');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');

// 🔐 PAWAPAY CONFIG
// Reads dynamically from process.env so Sandbox vs Production switches cleanly via env vars
const getConfig = () => {
    const token = (process.env.PAWAPAY_TOKEN || '').trim();
    const rawBaseUrl = (process.env.PAWAPAY_BASE_URL || '').trim().replace(/\/+$/, '');
    const defaultBaseUrl = process.env.NODE_ENV === 'production'
        ? 'https://api.pawapay.io/v2'
        : 'https://api.sandbox.pawapay.io/v2';

    let baseUrl = rawBaseUrl || defaultBaseUrl;
    baseUrl = baseUrl.replace(/\/(deposits|payouts)\/?$/i, '').replace(/\/+$/, '');
    if (!/\/v\d+$/i.test(baseUrl)) {
        baseUrl = `${baseUrl}/v2`;
    }

    const isV2 = /\/v2$/i.test(baseUrl);
    return { token, baseUrl, isV2 };
};

// 🛠️ HELPER: Format Phone Number
// PawaPay strictly requires the MSISDN format with country code and NO plus sign (e.g., 237671234567)
const formatPhone = (phone) => {
    if (!phone) return "";
    let cleanPhone = String(phone).replace(/\D/g, '');
    if (cleanPhone.startsWith('00237')) {
        cleanPhone = cleanPhone.slice(2);
    }
    if (cleanPhone.length === 9) {
        cleanPhone = '237' + cleanPhone;
    }
    return cleanPhone;
};

const isValidCameroonPhone = (phone) => /^237[26]\d{8}$/.test(formatPhone(phone));
const isTokenConfigured = () => Boolean((process.env.PAWAPAY_TOKEN || '').trim());

const verifyWebhookSignature = (rawBody, signatureHeader) => {
    const webhookSecret = (process.env.PAWAPAY_WEBHOOK_SECRET || '').trim();
    if (!webhookSecret) return { enforced: false, valid: true };
    if (!signatureHeader || typeof signatureHeader !== 'string') {
        return { enforced: true, valid: false };
    }

    const expectedHex = crypto
        .createHmac('sha256', webhookSecret)
        .update(rawBody || '')
        .digest('hex');

    const provided = signatureHeader.trim().replace(/^sha256=/i, '');
    const expectedBuf = Buffer.from(expectedHex, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');
    if (expectedBuf.length !== providedBuf.length) {
        return { enforced: true, valid: false };
    }

    return {
        enforced: true,
        valid: crypto.timingSafeEqual(expectedBuf, providedBuf)
    };
};

// 🛠️ HELPER: Determine Provider / Correspondent (Cameroon MTN or Orange)
// PawaPay Cameroon codes: MTN_MOMO_CMR and ORANGE_CMR
const getProvider = (cleanPhone, momoProvider = null) => {
    const provider = typeof momoProvider === 'string' ? momoProvider.trim().toUpperCase() : '';
    if (provider === 'ORANGE' || provider === 'ORANGE_CMR' || provider === 'ORANGE_MOMO_CMR') {
        return 'ORANGE_CMR';
    }
    if (provider === 'MTN' || provider === 'MTN_MOMO_CMR') {
        return 'MTN_MOMO_CMR';
    }
    // Cameroon prefixes: Orange = 69x, 655-659; MTN = 67x, 68x, 650-654
    if (/^237(69|65[5-9])/.test(cleanPhone)) return 'ORANGE_CMR';
    return 'MTN_MOMO_CMR';
};

const getPhonePrefixProvider = (cleanPhone) => {
    if (/^237(69|65[5-9])/.test(cleanPhone)) return 'ORANGE_CMR';
    if (/^237(67|68|65[0-4])/.test(cleanPhone)) return 'MTN_MOMO_CMR';
    return null;
};

exports.formatPhone = formatPhone;
exports.isValidCameroonPhone = isValidCameroonPhone;
exports.isTokenConfigured = isTokenConfigured;
exports.verifyWebhookSignature = verifyWebhookSignature;
exports.getProvider = getProvider;
exports.getPhonePrefixProvider = getPhonePrefixProvider;

// PawaPay requires customerMessage / statementDescription to be 4-22 alphanumeric/space chars
const sanitizeDescription = (description, fallback = 'Zamdey Payout') => {
    const cleaned = String(description || fallback)
        .replace(/[^a-zA-Z0-9 ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 22);
    return cleaned.length >= 4 ? cleaned : fallback;
};

const FRIENDLY_FAILURE_MESSAGES = {
    PAYMENT_NOT_APPROVED: 'Payment was not approved on your phone (timed out or cancelled). Please try again.',
    INSUFFICIENT_BALANCE: 'Insufficient Mobile Money balance. Please top up and try again.',
    PAYER_LIMIT_REACHED: 'Your Mobile Money transaction limit has been reached.',
    PAYER_NOT_FOUND: 'No active Mobile Money account was found for this phone number.',
    WALLET_NOT_FOUND: 'No active Mobile Money wallet was found for this phone number.',
    INVALID_PAYER_FORMAT: 'Please check your Mobile Money phone number and try again.',
    INVALID_PHONE_NUMBER: 'Please check your Mobile Money phone number and try again.',
    AMOUNT_TOO_SMALL: 'Order total is below the minimum Mobile Money payment amount.',
    AMOUNT_TOO_LARGE: 'Order total exceeds the maximum Mobile Money payment amount.',
    AMOUNT_OUT_OF_BOUNDS: 'Order total is outside the allowed Mobile Money payment range.',
    INVALID_AMOUNT: 'Invalid payment amount. Mobile Money requires a whole XAF amount.',
    PROVIDER_TEMPORARILY_UNAVAILABLE: 'Mobile Money network is temporarily unavailable. Please try again shortly.',
    UNSPECIFIED_FAILURE: 'Mobile Money could not complete this payment. Please try again.',
};

const extractFailureDetails = (data, fallback = 'PawaPay request failed') => {
    const code =
        data?.failureReason?.failureCode ||
        data?.rejectionReason?.rejectionCode ||
        data?.errorCode ||
        null;
    const rawMessage =
        data?.failureReason?.failureMessage ||
        data?.rejectionReason?.rejectionMessage ||
        data?.errorMessage ||
        data?.message ||
        fallback;
    const normalizedCode = code ? String(code).trim().toUpperCase() : null;
    const friendlyMessage = (normalizedCode && FRIENDLY_FAILURE_MESSAGES[normalizedCode]) || rawMessage;
    return {
        code: normalizedCode,
        message: friendlyMessage,
        rawMessage,
    };
};

const extractFailureMessage = (data, fallback = 'PawaPay request failed') => {
    return extractFailureDetails(data, fallback).message;
};

// ==========================================
// 1. DEPOSITS (PAY-INS: Customers paying for food)
// ==========================================
exports.initiateCharge = async (amount, phoneNumber, orderId, momoProvider = null) => {
    const { token, baseUrl, isV2 } = getConfig();
    const depositId = uuidv4();
    const cleanPhone = formatPhone(phoneNumber);
    const provider = getProvider(cleanPhone, momoProvider);
    const roundedAmount = Math.round(Number(amount));
    const safeDesc = sanitizeDescription(`Zamdey Order ${String(orderId || '').substring(0, 8)}`, 'Zamdey Order');

    if (!/^237[26]\d{8}$/.test(cleanPhone) || !Number.isFinite(roundedAmount) || roundedAmount <= 0) {
        return { success: false, error: 'Invalid Cameroon mobile money phone number or amount' };
    }

    if (!token) {
        if (process.env.NODE_ENV === 'production') {
            console.error("❌ PawaPay Deposit Error: PAWAPAY_TOKEN is missing in production.");
            return { success: false, error: 'PawaPay token is not configured' };
        }
        console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Deposit Success.");
        return { success: true, status: 'SIMULATED', depositId };
    }

    console.log(`🔌 PawaPay [DEPOSIT]: Charging ${roundedAmount} XAF via ${provider} for Order ${orderId} (${baseUrl})`);

    const payload = isV2
        ? {
            depositId,
            amount: roundedAmount.toString(),
            currency: "XAF",
            payer: {
                type: "MMO",
                accountDetails: {
                    phoneNumber: cleanPhone,
                    provider
                }
            },
            clientReferenceId: String(orderId || depositId).slice(0, 64),
            customerMessage: safeDesc
        }
        : {
            depositId,
            amount: roundedAmount.toString(),
            currency: "XAF",
            country: "CMR",
            correspondent: provider,
            payer: {
                type: "MSISDN",
                address: {
                    value: cleanPhone
                }
            },
            customerTimestamp: new Date().toISOString(),
            statementDescription: safeDesc
        };

    try {
        const response = await axios.post(
            `${baseUrl}/deposits`,
            payload,
            {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                timeout: 20000
            }
        );

        const remoteStatus = response.data?.status ? String(response.data.status).toUpperCase() : 'ACCEPTED';
        if (remoteStatus === 'REJECTED' || remoteStatus === 'FAILED') {
            const details = extractFailureDetails(response.data, 'Deposit rejected by PawaPay');
            console.error(`❌ PawaPay Deposit Rejected (${depositId}, ${provider}, ${details.code || 'NO_CODE'}):`, response.data);
            return {
                success: false,
                status: remoteStatus,
                depositId,
                error: details.message,
                failureCode: details.code,
                failureMessage: details.message,
                originalData: response.data
            };
        }

        console.log(`✅ PawaPay Deposit Accepted (${depositId}, ${provider}, status=${remoteStatus})`);
        return {
            success: true,
            status: remoteStatus === 'ACCEPTED' ? 'PENDING' : remoteStatus,
            depositId,
            originalData: response.data
        };

    } catch (error) {
        const details = extractFailureDetails(error.response?.data, error.message);
        console.error(`❌ PawaPay Deposit Error (${depositId}, ${provider}, HTTP ${error.response?.status || 'NO_RESP'}, ${details.code || 'NO_CODE'}):`, error.response?.data || error.message);
        return {
            success: false,
            error: details.message,
            failureCode: details.code,
            failureMessage: details.message
        };
    }
};

// ==========================================
// 2. PAYOUTS (DISBURSEMENTS: Vendors & Riders cashing out)
// ==========================================
exports.initiatePayout = async (
    amount,
    phoneNumber,
    payoutReference,
    description = 'Zamdey Payout',
    momoProvider = null
) => {
    const { token, baseUrl, isV2 } = getConfig();
    const payoutId = uuidv4();
    const cleanPhone = formatPhone(phoneNumber);
    const provider = getProvider(cleanPhone, momoProvider);
    const roundedAmount = Math.round(Number(amount));
    const safeDesc = sanitizeDescription(description, 'Zamdey Payout');

    if (!/^237[26]\d{8}$/.test(cleanPhone) || !Number.isFinite(roundedAmount) || roundedAmount <= 0) {
        return { success: false, error: 'Invalid Cameroon mobile money phone number or amount' };
    }

    if (!token) {
        if (process.env.NODE_ENV === 'production') {
            console.error("❌ PawaPay Payout Error: PAWAPAY_TOKEN is missing in production.");
            return { success: false, error: 'PawaPay token is not configured' };
        }
        console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Payout Success.");
        return { success: true, status: 'SIMULATED', payoutId };
    }

    console.log(`💸 PawaPay [PAYOUT]: Sending ${roundedAmount} XAF to ${cleanPhone} via ${provider} (Ref: ${payoutReference})`);

    const payload = isV2
        ? {
            payoutId,
            amount: roundedAmount.toString(),
            currency: "XAF",
            recipient: {
                type: "MMO",
                accountDetails: {
                    phoneNumber: cleanPhone,
                    provider
                }
            },
            clientReferenceId: String(payoutReference || payoutId).slice(0, 64),
            customerMessage: safeDesc
        }
        : {
            payoutId,
            amount: roundedAmount.toString(),
            currency: "XAF",
            country: "CMR",
            correspondent: provider,
            recipient: {
                type: "MSISDN",
                address: {
                    value: cleanPhone
                }
            },
            customerTimestamp: new Date().toISOString(),
            statementDescription: safeDesc
        };

    try {
        const response = await axios.post(
            `${baseUrl}/payouts`,
            payload,
            {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                timeout: 20000
            }
        );

        const remoteStatus = response.data?.status ? String(response.data.status).toUpperCase() : 'ACCEPTED';
        if (remoteStatus === 'REJECTED' || remoteStatus === 'FAILED') {
            const msg = extractFailureMessage(response.data, 'Payout rejected by PawaPay');
            console.error("❌ PawaPay Payout Rejected:", response.data);
            return {
                success: false,
                status: remoteStatus,
                ambiguous: false,
                payoutId,
                error: msg,
                originalData: response.data
            };
        }

        return {
            success: true,
            status: 'PENDING',
            payoutId,
            originalData: response.data
        };

    } catch (error) {
        const status = error.response?.status;
        const ambiguous = !status || status >= 500 || error.code === 'ECONNABORTED';
        console.error("❌ PawaPay Payout Error:", error.response?.data || error.message);
        return {
            success: false,
            ambiguous,
            payoutId,
            error: extractFailureMessage(error.response?.data, error.message)
        };
    }
};

// Helper to normalize both v2 ({ status: 'FOUND', data: { status: 'COMPLETED' } }) and v1 ([{ status: 'COMPLETED' }]) responses
const extractTransactionRecord = (responseData) => {
    if (Array.isArray(responseData)) {
        return responseData[0] || null;
    }
    if (responseData && typeof responseData === 'object' && responseData.data) {
        return responseData.data;
    }
    return responseData || null;
};

// ==========================================
// 3. STATUS CHECK (Poll PawaPay Deposit & Payout Status)
// ==========================================
exports.checkDepositStatus = async (depositId) => {
    const { token, baseUrl } = getConfig();
    if (!depositId) {
        return { success: false, error: 'Missing depositId' };
    }

    if (!token) {
        return { success: false, error: 'PawaPay token is not configured' };
    }

    try {
        const response = await axios.get(
            `${baseUrl}/deposits/${encodeURIComponent(depositId)}`,
            {
                headers: {
                    'Authorization': `Bearer ${token}`
                },
                timeout: 15000
            }
        );

        if (response.data?.status === 'NOT_FOUND') {
            return { success: false, status: 'NOT_FOUND', error: 'Deposit not found on PawaPay' };
        }

        const record = extractTransactionRecord(response.data);
        const status = record?.status ? String(record.status).toUpperCase() : null;
        const details = (status && ['FAILED', 'REJECTED', 'CANCELLED'].includes(status))
            ? extractFailureDetails(record, 'Payment was not completed.')
            : { code: null, message: null };

        if (status && ['FAILED', 'REJECTED', 'CANCELLED'].includes(status)) {
            console.warn(`⚠️ PawaPay Deposit Status ${depositId}: ${status} (${details.code || 'NO_CODE'}) — ${details.message}`);
        }

        return {
            success: Boolean(status),
            status,
            failureCode: details.code,
            failureMessage: details.message,
            record
        };
    } catch (error) {
        const details = extractFailureDetails(error.response?.data, error.message);
        console.error(`❌ PawaPay Deposit Status Error (${depositId}, HTTP ${error.response?.status || 'NO_RESP'}):`, error.response?.data || error.message);
        return {
            success: false,
            error: details.message,
            failureCode: details.code,
            failureMessage: details.message
        };
    }
};

exports.checkPayoutStatus = async (payoutId) => {
    const { token, baseUrl } = getConfig();
    if (!payoutId) {
        return { success: false, error: 'Missing payoutId' };
    }

    if (!token) {
        return { success: false, error: 'PawaPay token is not configured' };
    }

    try {
        const response = await axios.get(
            `${baseUrl}/payouts/${encodeURIComponent(payoutId)}`,
            {
                headers: {
                    'Authorization': `Bearer ${token}`
                },
                timeout: 15000
            }
        );

        if (response.data?.status === 'NOT_FOUND') {
            return { success: false, status: 'NOT_FOUND', error: 'Payout not found on PawaPay' };
        }

        const record = extractTransactionRecord(response.data);
        const status = record?.status ? String(record.status).toUpperCase() : null;
        const details = (status && ['FAILED', 'REJECTED', 'CANCELLED'].includes(status))
            ? extractFailureDetails(record, 'Payout failed.')
            : { code: null, message: null };

        return {
            success: Boolean(status),
            status,
            failureCode: details.code,
            failureMessage: details.message,
            record
        };
    } catch (error) {
        const details = extractFailureDetails(error.response?.data, error.message);
        console.error(`❌ PawaPay Payout Status Error (${payoutId}, HTTP ${error.response?.status || 'NO_RESP'}):`, error.response?.data || error.message);
        return {
            success: false,
            error: details.message,
            failureCode: details.code,
            failureMessage: details.message
        };
    }
};