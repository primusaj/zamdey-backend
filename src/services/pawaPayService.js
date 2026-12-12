const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

// 🔐 PAWAPAY CONFIG
// Use environment variables so you can switch from Sandbox to Production without changing code
const CONFIG = {
    token: process.env.PAWAPAY_TOKEN,
    // Sandbox: https://api.sandbox.pawapay.cloud/v1
    // Production: https://api.pawapay.cloud/v1
    baseUrl: process.env.PAWAPAY_BASE_URL || 'https://api.sandbox.pawapay.cloud/v1', 
};

// 🛠️ HELPER: Format Phone Number
// PawaPay strictly requires the MSISDN format with country code and NO plus sign (e.g., 237671234567)
const formatPhone = (phone) => {
    if (!phone) return "";
    let cleanPhone = phone.replace(/\D/g, ''); // Remove spaces, dashes, plus signs
    // If user entered 9 digits (e.g., 671234567), append Cameroon country code
    if (cleanPhone.length === 9) {
        cleanPhone = '237' + cleanPhone;
    }
    return cleanPhone;
};

// 🛠️ HELPER: Determine Carrier (MTN or Orange)
const getCorrespondent = (cleanPhone, momoProvider = null) => {
    const provider = typeof momoProvider === 'string' ? momoProvider.trim().toUpperCase() : '';
    if (provider === 'ORANGE') return 'ORANGE_MOMO_CMR';
    if (provider === 'MTN') return 'MTN_MOMO_CMR';
    // Cameroon prefixes: Orange = 69x, 655-659; MTN = 67x, 68x, 650-654
    if (/^237(69|65[5-9])/.test(cleanPhone)) return 'ORANGE_MOMO_CMR';
    return 'MTN_MOMO_CMR';
};

const sanitizeDescription = (description, fallback = 'Zamdey Payout') => {
    return (
        String(description || fallback)
            .replace(/[^a-zA-Z0-9 ]/g, '')
            .trim()
            .slice(0, 22) || fallback
    );
};

// ==========================================
// 1. DEPOSITS (PAY-INS: Customers paying for food)
// ==========================================
exports.initiateCharge = async (amount, phoneNumber, orderId, momoProvider = null) => {
    const depositId = uuidv4();
    const cleanPhone = formatPhone(phoneNumber);
    const correspondent = getCorrespondent(cleanPhone, momoProvider);
    const roundedAmount = Math.round(Number(amount));
    const safeDesc = sanitizeDescription(`Zamdey Order ${String(orderId || '').substring(0, 8)}`, 'Zamdey Order');

    if (!cleanPhone || !Number.isFinite(roundedAmount) || roundedAmount <= 0) {
        return { success: false, error: 'Invalid deposit phone number or amount' };
    }

    if (!CONFIG.token) {
        if (process.env.NODE_ENV === 'production') {
            console.error("❌ PawaPay Deposit Error: PAWAPAY_TOKEN is missing in production.");
            return { success: false, error: 'PawaPay token is not configured' };
        }
        console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Deposit Success.");
        return { success: true, status: 'SIMULATED', depositId: depositId };
    }

    console.log(`🔌 PawaPay [DEPOSIT]: Charging ${roundedAmount} XAF via ${correspondent} for Order ${orderId}`);

    try {
        const response = await axios.post(
            `${CONFIG.baseUrl}/deposits`,
            {
                depositId: depositId,
                amount: roundedAmount.toString(),
                currency: "XAF",
                country: "CMR",
                correspondent: correspondent,
                payer: {
                    type: "MSISDN",
                    address: cleanPhone
                },
                statementDescription: safeDesc
            },
            {
                headers: {
                    'Authorization': `Bearer ${CONFIG.token}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        return {
            success: true,
            status: 'PENDING',
            depositId: depositId,
            originalData: response.data
        };

    } catch (error) {
        console.error("❌ PawaPay Deposit Error:", error.response?.data || error.message);
        return { success: false, error: error.response?.data?.failureReason?.failureMessage || error.message };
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
    const payoutId = uuidv4(); // Unique ID for PawaPay tracking
    const cleanPhone = formatPhone(phoneNumber);
    const correspondent = getCorrespondent(cleanPhone, momoProvider);
    const roundedAmount = Math.round(Number(amount));
    const safeDesc = sanitizeDescription(description, 'Zamdey Payout');

    if (!cleanPhone || !Number.isFinite(roundedAmount) || roundedAmount <= 0) {
        return { success: false, error: 'Invalid payout phone number or amount' };
    }

    if (!CONFIG.token) {
        if (process.env.NODE_ENV === 'production') {
            console.error("❌ PawaPay Payout Error: PAWAPAY_TOKEN is missing in production.");
            return { success: false, error: 'PawaPay token is not configured' };
        }
        console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Payout Success.");
        return { success: true, status: 'SIMULATED', payoutId: payoutId };
    }

    console.log(`💸 PawaPay [PAYOUT]: Sending ${roundedAmount} XAF to ${cleanPhone} via ${correspondent} (Ref: ${payoutReference})`);

    try {
        const response = await axios.post(
            `${CONFIG.baseUrl}/payouts`,
            {
                payoutId: payoutId,
                amount: roundedAmount.toString(),
                currency: "XAF",
                country: "CMR",
                correspondent: correspondent,
                recipient: {
                    type: "MSISDN",
                    address: cleanPhone
                },
                statementDescription: safeDesc
            },
            {
                headers: {
                    'Authorization': `Bearer ${CONFIG.token}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        return {
            success: true,
            status: 'PENDING',
            payoutId: payoutId,
            originalData: response.data
        };

    } catch (error) {
        console.error("❌ PawaPay Payout Error:", error.response?.data || error.message);
        return { success: false, error: error.response?.data?.failureReason?.failureMessage || error.message };
    }
};

// ==========================================
// 3. STATUS CHECK (Poll PawaPay Deposit Status)
// ==========================================
exports.checkDepositStatus = async (depositId) => {
    if (!depositId) {
        return { success: false, error: 'Missing depositId' };
    }

    if (!CONFIG.token) {
        return { success: false, error: 'PawaPay token is not configured' };
    }

    try {
        const response = await axios.get(
            `${CONFIG.baseUrl}/deposits/${encodeURIComponent(depositId)}`,
            {
                headers: {
                    'Authorization': `Bearer ${CONFIG.token}`
                }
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
            error: error.response?.data?.failureReason?.failureMessage || error.message
        };
    }
};