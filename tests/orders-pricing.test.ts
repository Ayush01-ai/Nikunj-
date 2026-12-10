import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { orderTotals, deliveryPolicy, lowestPricing, sizeForColour, sizesForColour } from '@/cms/lib/pricing';

describe('colour-limited sizes', () => {
  const product = {
    price: 999,
    stock: 10,
    sizes: [{ label: '1', priceModifier: 0 }, { label: '2', priceModifier: 0 }, { label: '5', priceModifier: 0 }],
    colors: [
      { label: 'Plain Blue', price: 179, sizes: ['1', '2'] },
      { label: 'Classic Yellow', price: 299, sizes: ['5'] },
    ],
  };

  it('offers only the sizes a colour comes in and moves the size when the colour changes', () => {
    expect(sizesForColour(product, 'Classic Yellow').map((s) => s.label)).toEqual(['5']);
    expect(sizeForColour(product, 'Classic Yellow', '2')).toBe('5');
    expect(sizeForColour(product, 'Plain Blue', '2')).toBe('2');
  });

  it('prices "From ₹X" over real colour/size combinations only', () => {
    expect(lowestPricing(product)).toMatchObject({ price: 179, hasRange: true });
  });
});

// The amount charged (Order.total → Cashfree order_amount) must be subtotal + delivery − discount,
// with delivery taken from Studio Site Settings, and must equal what the checkout showed.
const mocks = vi.hoisted(() => {
  const settings = { current: { freeDeliveryThreshold: 599, deliveryCharge: 99 } as Record<string, unknown> | null };
  const productPrice = { current: 499 };
  const productOverride = { current: null as Record<string, unknown> | null };
  const sanitySync = {
    pushConfirmed: vi.fn(async () => undefined),
    pushAwaiting: vi.fn(async () => undefined),
  };
  class StockLockUnavailableError extends Error {}
  const withStockLock = vi.fn((_ids: string[], fn: () => unknown) => fn());
  const cdnFetch = vi.fn(async (query: string) => {
    if (String(query).includes('_type == "product"')) {
      return [{ _id: 'prod-1', name: 'Attar', price: productPrice.current, stock: 10, sizes: [], colors: [], ...productOverride.current }];
    }
    return { freeDeliveryThreshold: 0, deliveryCharge: 0 }; // stale CDN copy — must never be used for pricing
  });
  const freshFetch = vi.fn(async (query: string) => {
    if (String(query).includes('siteSettings')) return settings.current;
    return null; // coupon lookup
  });
  return {
    settings,
    productPrice,
    productOverride,
    sanitySync,
    StockLockUnavailableError,
    withStockLock,
    cdnFetch,
    freshFetch,
    withConfig: vi.fn(() => ({ fetch: freshFetch })),
    create: vi.fn(async (doc: Record<string, unknown>) => ({ ...doc, _id: { toString: () => 'mongo-id' } })),
  };
});

vi.mock('@/backend/lib/mongodb', async () => ({
  ...(await vi.importActual<typeof import('@/backend/lib/mongodb')>('@/backend/lib/mongodb')),
  connectDB: vi.fn(async () => undefined),
}));
vi.mock('@/backend/models/Order', () => ({ Order: { create: mocks.create, countDocuments: vi.fn(async () => 0) } }));
vi.mock('@/backend/lib/clerk', () => ({ requireAuthHybrid: vi.fn().mockRejectedValue(new Error('no session')) }));
vi.mock('@/cms/lib/client', () => ({ client: { fetch: mocks.cdnFetch, withConfig: mocks.withConfig }, writeClient: {} }));
vi.mock('@/backend/lib/orderNotify', () => ({ snapshotForOrder: vi.fn(async () => undefined) }));
vi.mock('@/backend/lib/guestPaymentProof', () => ({ createGuestPaymentProof: vi.fn(() => 'session-guest-proof') }));
vi.mock('@/backend/lib/stockHold', () => ({
  StockLockUnavailableError: mocks.StockLockUnavailableError,
  heldQuantities: vi.fn(async () => new Map()),
  holdKey: (id: string) => id,
  withStockLock: mocks.withStockLock,
}));
vi.mock('@/backend/lib/sanityOrders', () => ({
  getAdminSettings: vi.fn(),
  getSanityOrderStatuses: vi.fn(),
  getSanityOrders: vi.fn(),
  pushConfirmedOrderToSanity: mocks.sanitySync.pushConfirmed,
  pushAwaitingPaymentOrderToSanity: mocks.sanitySync.pushAwaiting,
}));

let ipSeq = 0;
function placeOrder(extra: Record<string, unknown> = {}, quantity = 1) {
  ipSeq += 1;
  return new NextRequest('https://example.test/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: 'prod-1', quantity }],
      shippingAddress: { fullName: 'Test Buyer', phone: '9876543210', line1: '1 Test Street', city: 'Mathura', state: 'Uttar Pradesh', pincode: '281001' },
      paymentMethod: 'upi',
      ...extra,
    }),
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${ipSeq}` },
  });
}

describe('orderTotals', () => {
  it('adds the delivery charge below the free-delivery threshold', () => {
    expect(orderTotals(300, 0, { freeDeliveryThreshold: 399, deliveryCharge: 99 })).toMatchObject({ deliveryCharge: 99, total: 399 });
  });

  it('makes delivery free at or above the threshold (decided on the pre-coupon subtotal)', () => {
    expect(orderTotals(999, 100, { freeDeliveryThreshold: 399, deliveryCharge: 99 })).toMatchObject({ deliveryCharge: 0, discount: 100, total: 899 });
    expect(orderTotals(499, 0, { freeDeliveryThreshold: 499, deliveryCharge: 40 })).toMatchObject({ deliveryCharge: 0, total: 499 });
  });

  it('subtracts the discount but never below zero items value', () => {
    expect(orderTotals(300, 1000, { freeDeliveryThreshold: 399, deliveryCharge: 40 })).toMatchObject({ discount: 300, total: 40 });
  });

  it('falls back to safe defaults for missing or invalid settings', () => {
    expect(deliveryPolicy(null)).toEqual({ freeDeliveryThreshold: 399, deliveryCharge: 99 });
    expect(deliveryPolicy({ freeDeliveryThreshold: -5, deliveryCharge: Number.NaN })).toEqual({ freeDeliveryThreshold: 399, deliveryCharge: 99 });
    expect(deliveryPolicy({ freeDeliveryThreshold: 0, deliveryCharge: 0 })).toEqual({ freeDeliveryThreshold: 0, deliveryCharge: 0 });
  });

  it('uses the fixed COD charge and gives no prepaid discount', () => {
    const settings = { freeDeliveryThreshold: 399, deliveryCharge: 99 };

    expect(orderTotals(250, 0, settings, 'cod')).toMatchObject({
      deliveryCharge: 60,
      couponDiscount: 0,
      prepaidDiscount: 0,
      total: 310,
    });
    expect(orderTotals(250, 0, settings, 'online')).toMatchObject({
      deliveryCharge: 99,
      couponDiscount: 0,
      prepaidDiscount: 0,
      total: 349,
    });
    expect(orderTotals(500, 0, settings, 'cod')).toMatchObject({
      deliveryCharge: 60,
      total: 560,
    });
  });
});

describe('POST /api/orders — delivery charge and total', () => {
  beforeEach(() => {
    mocks.create.mockClear();
    mocks.sanitySync.pushConfirmed.mockClear();
    mocks.sanitySync.pushAwaiting.mockClear();
    mocks.withStockLock.mockClear().mockImplementation((_ids: string[], fn: () => unknown) => fn());
    mocks.settings.current = { freeDeliveryThreshold: 599, deliveryCharge: 99 };
    mocks.productPrice.current = 499;
    mocks.productOverride.current = null;
  });

  it('rejects a size the chosen colour does not come in, and charges the colour price otherwise', async () => {
    mocks.productOverride.current = {
      sizes: [{ label: '1', stock: 10 }, { label: '3', stock: 10 }],
      colors: [{ label: 'Plain Blue & White', price: 179, sizes: ['1'] }],
    };
    const { POST } = await import('@/app/api/orders/route');
    const bad = await POST(placeOrder({ items: [{ productId: 'prod-1', quantity: 1, selectedSize: '3', selectedColor: 'Plain Blue & White' }] }));
    expect(bad.status).toBe(400);
    const ok = await POST(placeOrder({ paymentMethod: 'online', items: [{ productId: 'prod-1', quantity: 1, selectedSize: '1', selectedColor: 'Plain Blue & White' }] }));
    expect(ok.status).toBe(200);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ subtotal: 179 }));
  });

  it('stores the undiscounted online total sent to Cashfree', async () => {
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ paymentMethod: 'online', expectedTotal: 598 }));
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(598);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal: 499, deliveryCharge: 99, discount: 0, total: 598 }),
    );
  });

  it('creates online-payment orders as pending for Cashfree checkout', async () => {
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ paymentMethod: 'online', expectedTotal: 598 }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.guestProof).toBe('session-guest-proof');
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: 'online',
        paymentStatus: 'pending',
        status: 'pending',
        discount: 0,
        total: 598,
      }),
    );
    expect(mocks.sanitySync.pushAwaiting).not.toHaveBeenCalled();
    expect(mocks.sanitySync.pushConfirmed).not.toHaveBeenCalled();
  });

  it('charges COD delivery and keeps COD orders on the confirmed Sanity path', async () => {
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ paymentMethod: 'cod', expectedTotal: 559 }));

    expect(res.status).toBe(200);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ paymentMethod: 'cod', deliveryCharge: 60, discount: 0, total: 559 }),
    );
    expect(mocks.sanitySync.pushConfirmed).toHaveBeenCalledTimes(1);
    expect(mocks.sanitySync.pushAwaiting).not.toHaveBeenCalled();
  });

  it('rejects COD orders below the minimum amount', async () => {
    mocks.productPrice.current = 199;
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ paymentMethod: 'cod' }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/₹200 or more/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('returns a retryable error instead of creating an order when stock locking fails', async () => {
    mocks.withStockLock.mockImplementation(() => Promise.reject(new mocks.StockLockUnavailableError()));
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ paymentMethod: 'online', expectedTotal: 598 }));

    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/Please try again/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('reads delivery settings uncached, never from the CDN copy', async () => {
    const { POST } = await import('@/app/api/orders/route');
    await POST(placeOrder());
    expect(mocks.withConfig).toHaveBeenCalledWith({ useCdn: false });
    expect(mocks.freshFetch).toHaveBeenCalledWith(expect.stringContaining('siteSettings'));
    expect(mocks.cdnFetch).not.toHaveBeenCalledWith(expect.stringContaining('siteSettings'));
  });

  it('applies free delivery from Site Settings', async () => {
    mocks.settings.current = { freeDeliveryThreshold: 499, deliveryCharge: 40 };
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ expectedTotal: 499 }));
    expect(res.status).toBe(200);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ deliveryCharge: 0, total: 499 }));
  });

  it('refuses (409, no order created) when the shown total differs from the server total', async () => {
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ expectedTotal: 499 }));
    const json = await res.json();
    expect(res.status).toBe(409);
    expect(json.code).toBe('TOTAL_CHANGED');
    expect(json.pricing).toMatchObject({ subtotal: 499, deliveryCharge: 99, discount: 0, total: 598 });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric expected total', async () => {
    const { POST } = await import('@/app/api/orders/route');
    const res = await POST(placeOrder({ expectedTotal: 'abc' }));
    expect(res.status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
