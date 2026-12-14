const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

// 🔐 PAWAPAY CONFIG
// Reads dynamically from process.env so Sandbox vs Production switches cleanly via env vars
const getConfig = () => {
    const token = (process.env.PAWAPAY_TOKEN || '').trim();
    const rawBaseUrl = (process.env.PAWAPAY_BASE_URL || '').trim().replace(/\/+$/, '');
    const defaultBaseUrl = process.env.NODE_ENV === 'production'
        ? 'https://api.pawapay.cloud/v1'
        : 'https://api.sandbox.pawapay.cloud/v1';

    let baseUrl = rawBaseUrl || defaultBaseUrl;
    if (!/\/v\d+$/i.test(baseUrl)) {
        baseUrl = `${baseUrl}/v1`;
    }

    return { token, baseUrl };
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

// 🛠️ HELPER: Determine Carrier (MTN or Orange)
const getCorrespondent = (cleanPhone, momoProvider = null) => {
    const provider = typeof momoProvider === 'string' ? momoProvider.trim().toUpperCase() : '';
    if (provider === 'ORANGE' || provider === 'ORANGE_MOMO_CMR') return 'ORANGE_MOMO_CMR';
    if (provider === 'MTN' || provider === 'MTN_MOMO_CMR') return 'MTN_MOMO_CMR';
    // Cameroon prefixes: Orange = 69x, 655-659; MTN = 67x, 68x, 650-654
    if (/^237(69|65[5-9])/.test(cleanPhone)) return 'ORANGE_MOMO_CMR';
    return 'MTN_MOMO_CMR';
};

// PawaPay requires statementDescription to be 4-22 alphanumeric/space chars
const sanitizeDescription = (description, fallback = 'Zamdey Payout') => {
    const cleaned = String(description || fallback)
        .replace(/[^a-zA-Z0-9 ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 22);
    return cleaned.length >= 4 ? cleaned : fallback;
};

const extractFailureMessage = (data, fallback = 'PawaPay request failed') => {
    return (
        data?.rejectionReason?.rejectionMessage ||
        data?.failureReason?.failureMessage ||
        data?.message ||
        fallback
    );
};

// ==========================================
// 1. DEPOSITS (PAY-INS: Customers paying for food)
// ==========================================
exports.initiateCharge = async (amount, phoneNumber, orderId, momoProvider = null) => {
    const { token, baseUrl } = getConfig();
    const depositId = uuidv4();
    const cleanPhone = formatPhone(phoneNumber);
    const correspondent = getCorrespondent(cleanPhone, momoProvider);
    const roundedAmount = Math.round(Number(amount));
    const safeDesc = sanitizeDescription(`Zamdey Order ${String(orderId || '').substring(0, 8)}`, 'Zamdey Order');

    if (!cleanPhone || cleanPhone.length < 11 || !Number.isFinite(roundedAmount) || roundedAmount <= 0) {
        return { success: false, error: 'Invalid deposit phone number or amount' };
    }

    if (!token) {
        if (process.env.NODE_ENV === 'production') {
            console.error("❌ PawaPay Deposit Error: PAWAPAY_TOKEN is missing in production.");
            return { success: false, error: 'PawaPay token is not configured' };
        }
        console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Deposit Success.");
        return { success: true, status: 'SIMULATED', depositId };
    }

    console.log(`🔌 PawaPay [DEPOSIT]: Charging ${roundedAmount} XAF via ${correspondent} for Order ${orderId} (${baseUrl})`);

    try {
        const response = await axios.post(
            `${baseUrl}/deposits`,
            {
                depositId,
                amount: roundedAmount.toString(),
                currency: "XAF",
                country: "CMR",
                correspondent,
                payer: {
                    type: "MSISDN",
                    address: {
                        value: cleanPhone
                    }
                },
                customerTimestamp: new Date().toISOString(),
                statementDescription: safeDesc
            },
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
            const msg = extractFailureMessage(response.data, 'Deposit rejected by PawaPay');
            console.error("❌ PawaPay Deposit Rejected:", response.data);
            return {
                success: false,
                status: remoteStatus,
                depositId,
                error: msg,
                originalData: response.data
            };
        }

        return {
            success: true,
            status: 'PENDING',
            depositId,
            originalData: response.data
        };

    } catch (error) {
        console.error("❌ PawaPay Deposit Error:", error.response?.data || error.message);
        return {
            success: false,
            error: extractFailureMessage(error.response?.data, error.message)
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
    const { token, baseUrl } = getConfig();
    const payoutId = uuidv4();
    const cleanPhone = formatPhone(phoneNumber);
    const correspondent = getCorrespondent(cleanPhone, momoProvider);
    const roundedAmount = Math.round(Number(amount));
    const safeDesc = sanitizeDescription(description, 'Zamdey Payout');

    if (!cleanPhone || cleanPhone.length < 11 || !Number.isFinite(roundedAmount) || roundedAmount <= 0) {
        return { success: false, error: 'Invalid payout phone number or amount' };
    }

    if (!token) {
        if (process.env.NODE_ENV === 'production') {
            console.error("❌ PawaPay Payout Error: PAWAPAY_TOKEN is missing in production.");
            return { success: false, error: 'PawaPay token is not configured' };
        }
        console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Payout Success.");
        return { success: true, status: 'SIMULATED', payoutId };
    }

    console.log(`💸 PawaPay [PAYOUT]: Sending ${roundedAmount} XAF to ${cleanPhone} via ${correspondent} (Ref: ${payoutReference})`);

    try {
        const response = await axios.post(
            `${baseUrl}/payouts`,
            {
                payoutId,
                amount: roundedAmount.toString(),
                currency: "XAF",
                country: "CMR",
                correspondent,
                recipient: {
                    type: "MSISDN",
                    address: {
                        value: cleanPhone
                    }
                },
                customerTimestamp: new Date().toISOString(),
                statementDescription: safeDesc
            },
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
        console.error("❌ PawaPay Payout Error:", error.response?.data || error.message);
        return {
            success: false,
            error: extractFailureMessage(error.response?.data, error.message)
        };
    }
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

        const record = Array.isArray(response.data) ? response.data[0] : response.data;
        const status = record?.status ? String(record.status).toUpperCase() : null;

        return {
            success: Boolean(status),
            status,
            record
        };
    } catch (error) {
        console.error("❌ PawaPay Deposit Status Error:", error.response?.data || error.message);
        return {
            success: false,
            error: extractFailureMessage(error.response?.data, error.message)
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

        const record = Array.isArray(response.data) ? response.data[0] : response.data;
        const status = record?.status ? String(record.status).toUpperCase() : null;

        return {
            success: Boolean(status),
            status,
            record
        };
    } catch (error) {
        console.error("❌ PawaPay Payout Status Error:", error.response?.data || error.message);
        return {
            success: false,
            error: extractFailureMessage(error.response?.data, error.message)
        };
    }
};