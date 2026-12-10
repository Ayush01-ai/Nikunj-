'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import Script from 'next/script';
import { motion, AnimatePresence } from 'framer-motion';
import { Minus, Plus, Trash2, Tag, ShieldCheck, Truck, Banknote, Smartphone } from 'lucide-react';
import { useCartStore } from '@/frontend/store/cartStore';
import {
  COD_DELIVERY_CHARGE,
  COD_MINIMUM_ORDER_VALUE,
  getVariantPricing,
  orderTotals,
  sizesForColour,
} from '@/cms/lib/pricing';
import { useSiteSettings } from '@/frontend/providers/Providers';
import { useAuthStore } from '@/frontend/store/authStore';
import { fetchWithRetry } from '@/frontend/lib/fetchRetry';
import { Navbar } from '@/frontend/components/layout/Navbar';
import { Footer } from '@/frontend/components/layout/Footer';
import { SacredIcon } from '@/frontend/components/ui/SacredIcon';
import { BackButton } from '@/frontend/components/ui/BackButton';
import type { CartItem } from '@/types';
import { trackOnce } from '@/frontend/lib/analytics';
import toast from 'react-hot-toast';
import { CashfreeCheckout } from './CashfreeCheckout';

const STEPS = ['Cart', 'Address', 'Payment'] as const;
type Step = typeof STEPS[number];

const PAYMENT_METHODS = [
  { id: 'cod', label: 'Cash on Delivery', icon: Banknote },
  { id: 'online', label: 'Pay Online / Prepaid (UPI, Cards, Net Banking)', icon: Smartphone },
] as const;

interface Address {
  fullName: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  pincode: string;
}

export default function CheckoutPage() {
  const router = useRouter();
  const { items, updateQuantity, updateItemOptions, removeItem, removeItems, clearCart, selectedItems, selectedSubtotal, isSelected, toggleSelected } = useCartStore();
  const { user } = useAuthStore();

  const [step, setStep] = useState<Step>('Cart');
  const [couponInput, setCouponInput] = useState('');
  const [couponData, setCouponData] = useState<{ code: string; discountAmount: number; message: string } | null>(null);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [address, setAddress] = useState<Address>({
    fullName: user?.name || '',
    phone: user?.phone || '',
    line1: '', city: '', state: '', pincode: '',
  });
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'cod' | 'online'>('online');
  const [placing, setPlacing] = useState(false);
  const [pendingPayment, setPendingPayment] = useState<{ orderId: string; guestProof?: string; signature: string } | null>(null);

  const placingRef = useRef(false);

  // Checkout only ever acts on the items the customer selected in the cart/sidebar — any
  // items left deselected stay in the cart untouched (see cartStore's deselectedIds).
  const checkoutItems = selectedItems();
  const sub = selectedSubtotal();
  const paymentMethod = sub < COD_MINIMUM_ORDER_VALUE ? 'online' : selectedPaymentMethod;

  // Removes only the items that were actually purchased, leaving any deselected items
  // behind in the cart. Falls back to a full clear when every item was selected.
  const clearSelectedFromCart = () => {
    if (checkoutItems.length === items.length) clearCart();
    else removeItems(checkoutItems.map((item) => item.id));
  };
  const { settings } = useSiteSettings();
  // Set when the server's pricing differed from what was shown; its figures replace ours until the cart changes.
  const [serverPricing, setServerPricing] = useState<{
    subtotal: number;
    deliveryCharge: number;
    discount: number;
    couponDiscount: number;
    prepaidDiscount: number;
    total: number;
  } | null>(null);
  const shownTotals = orderTotals(sub, couponData?.discountAmount || 0, settings, paymentMethod);
  const FREE_DELIVERY_THRESHOLD = shownTotals.freeDeliveryThreshold;
  const summarySub = serverPricing?.subtotal ?? sub;
  const delivery = serverPricing?.deliveryCharge ?? shownTotals.deliveryCharge;
  const couponDiscount = serverPricing?.couponDiscount ?? shownTotals.couponDiscount;
  const prepaidDiscount = serverPricing?.prepaidDiscount ?? shownTotals.prepaidDiscount;
  const total = serverPricing?.total ?? shownTotals.total;

  useEffect(() => {
    setServerPricing(null);
  }, [sub, couponData, paymentMethod]);

  // The checkout page is a static asset, so placing the order may be the first request to reach a
  // cold Worker. A cheap, retried GET while the shopper fills the form warms it up first.
  useEffect(() => {
    fetchWithRetry('/api/auth/me', { cache: 'no-store' }).catch(() => undefined);
  }, []);

  // Steps are client state on one URL, so the global ScrollReset never fires. Without this the
  // previous step's scroll position is kept and a shorter next step (e.g. Address after a long
  // cart) opens on the footer. Also move focus so keyboard/screen-reader users land on the step.
  const stepTopRef = useRef<HTMLDivElement>(null);
  const firstStepRender = useRef(true);
  useEffect(() => {
    if (firstStepRender.current) {
      firstStepRender.current = false;
      return;
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    stepTopRef.current?.focus({ preventScroll: true });
  }, [step]);

  // Cart changed after coupon was applied — discount is no longer valid
  useEffect(() => {
    setCouponData(null);
  }, [sub]);

  // A valid mobile number is recorded (once per number per visit) so unfinished checkouts show up
  // in the Studio's Analytics tool for follow-up.
  useEffect(() => {
    const phone = address.phone;
    if (!/^[6-9]\d{9}$/.test(phone)) return;
    const timer = setTimeout(() => {
      trackOnce(`phone:${phone}`, 'phone_entered', {
        phone,
        name: address.fullName || undefined,
        cartValue: sub,
        cartItems: checkoutItems.map((i) => `${i.quantity}× ${i.name}`).join(', ').slice(0, 300),
      });
    }, 1500);
    return () => clearTimeout(timer);
    // Only a new phone number should trigger this; name/cart are captured as they are at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address.phone]);

  const validateCoupon = async () => {
    if (!couponInput.trim()) return;
    setValidatingCoupon(true);
    try {
      const res = await fetchWithRetry('/api/coupon/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: couponInput.trim().toUpperCase(), orderTotal: sub }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setCouponData(json.data);
      toast.success(json.data.message);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Invalid coupon');
    } finally {
      setValidatingCoupon(false);
    }
  };

  const couponSection = (
    <div className="p-4 bg-white border border-[var(--border)]">
      <p className="font-cinzel text-[10px] tracking-widest uppercase text-[var(--text-mid)] mb-2 flex items-center gap-2">
        <Tag size={12} /> Have a coupon?
      </p>
      <div className="flex gap-2">
        <input
          value={couponInput}
          onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
          className="divine-input flex-1 text-sm"
          placeholder="Enter coupon code"
          aria-label="Coupon code"
          maxLength={20}
        />
        <button onClick={validateCoupon} disabled={validatingCoupon} className="btn-outline-gold px-4 text-xs disabled:opacity-50">
          {validatingCoupon ? '...' : 'Apply'}
        </button>
      </div>
      {couponData && (
        <p className="text-green-600 text-[11px] mt-2 font-lato">✓ {couponData.code}: {couponData.message}</p>
      )}
    </div>
  );

  const orderSignature = JSON.stringify([
    checkoutItems.map((item: CartItem) => [item.productId, item.quantity, item.selectedSize, item.selectedColor]),
    address,
    couponData?.code ?? '',
  ]);

  const placeOrder = async (method: 'cod' | 'online') => {
    if (method === 'cod' && sub < COD_MINIMUM_ORDER_VALUE) {
      toast.error(`Cash on Delivery is available for orders of ₹${COD_MINIMUM_ORDER_VALUE} or more. Please choose prepaid payment.`);
      return;
    }
    if (placingRef.current) return;
    placingRef.current = true;
    const paymentMethod = method;
    const expectedTotal = orderTotals(sub, couponData?.discountAmount || 0, settings, method).total;

    setPlacing(true);
    try {
      const orderPayload = {
        items: checkoutItems.map((item: CartItem) => ({
          productId: item.productId,
          productName: item.name,
          image: item.image,
          quantity: item.quantity,
          selectedSize: item.selectedSize,
          selectedColor: item.selectedColor,
        })),
        shippingAddress: address,
        couponCode: couponData?.code,
        paymentMethod,
        expectedTotal,
      };

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };

      const res = await fetch('/api/orders', {
        method: 'POST',
        headers,
        body: JSON.stringify(orderPayload),
      });
      const json = await res.json();
      if (res.status === 409 && json?.code === 'TOTAL_CHANGED' && json.pricing) {
        setServerPricing(json.pricing);
      }
      if (!res.ok) throw new Error(json.error);

      if (paymentMethod === 'cod') {
        clearSelectedFromCart();
        router.push(`/confirmation?orderId=${encodeURIComponent(json.orderId)}`);
        setPlacing(false);
      } else {
        setPendingPayment({ orderId: json.orderId, guestProof: json.guestProof, signature: orderSignature });
        setPlacing(false);
        // Guests who still need phone verification get the visible payment step instead.
        if (!user && !json.guestProof) setStep('Payment');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to place order');
      setPlacing(false);
    } finally {
      placingRef.current = false;
    }
  };

  // Online payment is the primary path: entering the Payment step creates the order and
  // opens Cashfree straight away. A changed cart/address/coupon invalidates the pending order.
  useEffect(() => {
    if (pendingPayment && pendingPayment.signature !== orderSignature) setPendingPayment(null);
  }, [orderSignature, pendingPayment]);

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!mounted) {
    return (
      <>
        <Navbar settings={null} />
        <div className="min-h-screen bg-cream" aria-busy="true" />
        <Footer settings={null} />
      </>
    );
  }

  if (items.length === 0 && step === 'Cart') {
    return (
      <>
        <Navbar settings={null} />
        <div className="min-h-screen bg-cream flex items-center justify-center pt-8">
          <div className="text-center">
            <p className="font-crimson italic text-[var(--text-mid)] mb-4">
              {items.length === 0 ? 'Your cart is empty' : 'No items selected for checkout'}
            </p>
            <Link prefetch={false} href="/collections" className="btn-gold">Shop Now</Link>
          </div>
        </div>
        <Footer settings={null} />
      </>
    );
  }

  return (
    <>
      <Script src="https://sdk.cashfree.com/js/v3/cashfree.js" strategy="afterInteractive" />
      <Navbar settings={null} />
      <div className="min-h-screen bg-cream">
      <div className="max-w-6xl mx-auto px-4 py-8">
        <BackButton
          fallbackHref="/collections"
          label={step === 'Cart' ? 'Back' : `Back to ${STEPS[STEPS.indexOf(step) - 1]}`}
          onBack={step === 'Cart' ? undefined : () => setStep(STEPS[STEPS.indexOf(step) - 1])}
          className="mb-6"
        />
        {/* Step indicator */}
        <div
          ref={stepTopRef}
          tabIndex={-1}
          aria-label={`Checkout step ${STEPS.indexOf(step) + 1} of ${STEPS.length}: ${step}`}
          role="group"
          className="flex items-center justify-center gap-2 mb-10 focus:outline-none"
        >
          {STEPS.map((s, i) => (
            <React.Fragment key={s}>
              <div className={`font-cinzel text-[10px] tracking-widest uppercase px-4 py-1.5 transition-all ${
                step === s ? 'bg-gold text-white' : i < STEPS.indexOf(step) ? 'bg-gold/20 text-gold' : 'text-[var(--text-mid)]'
              }`}>
                {i + 1}. {s}
              </div>
              {i < STEPS.length - 1 && <span className="text-[var(--border)]">—</span>}
            </React.Fragment>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main content */}
          <div className="lg:col-span-2">
            <AnimatePresence mode="wait">
              {/* ── STEP 1: Cart ── */}
              {step === 'Cart' && (
                <motion.div key="cart" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                  <h2 className="font-cinzel text-base font-semibold text-deep mb-4">Your Items</h2>
                  <ul className="space-y-3" aria-label="Items in your cart">
                    {items.map((item: CartItem) => {
                      const href = item.href || `/products/${encodeURIComponent(item.slug)}`;
                      const meta = [item.category, item.productType, item.deity].filter(Boolean).join(' › ');
                      const selected = isSelected(item.id);
                      return (
                      <li key={item.id} className={`bg-white border border-[var(--border)] p-4 flex gap-3 focus-within:border-gold-dark ${selected ? '' : 'opacity-60'}`}>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleSelected(item.id)}
                          aria-label={`Include ${item.name} in this order`}
                          className="mt-1 h-5 w-5 flex-shrink-0 accent-[#B8860B] cursor-pointer"
                        />
                        {/* Image */}
                        <Link prefetch={false}
                          href={href}
                          className="relative w-20 h-[100px] flex-shrink-0 overflow-hidden bg-cream focus-visible:outline-2 focus-visible:outline-gold-dark"
                          aria-label={`View ${item.name}`}
                        >
                          {item.image ? (
                            <Image src={item.image} alt="" fill sizes="80px" className="object-cover hover:scale-105 transition-transform" />
                          ) : (
                            <div className="absolute inset-0 flex items-center justify-center bg-cream-200">
                              <SacredIcon name="lotus" size={24} className="text-gold" />
                            </div>
                          )}
                        </Link>
                        <div className="flex-1 min-w-0">
                          {meta && (
                            <p className="font-cinzel text-[10px] uppercase tracking-widest text-gold-dark truncate">{meta}</p>
                          )}
                          <Link prefetch={false}
                            href={href}
                            className="font-crimson text-base font-semibold text-deep hover:text-gold-dark underline-offset-2 hover:underline focus-visible:underline"
                          >
                            {item.name}
                          </Link>
                          <p className="font-lato text-xs text-[var(--text-mid)] mt-0.5">
                            ₹{item.price.toLocaleString('en-IN')} each
                          </p>

                          {/* Choices — editable when the product has options */}
                          <div className="flex flex-wrap gap-3 mt-2">
                            {item.options && item.options.length > 0 ? (
                              <label className="flex flex-col gap-1">
                                <span className="font-cinzel text-[10px] tracking-widest uppercase text-[var(--text-mid)]">Option</span>
                                <select
                                  value={item.selectedSize ?? ''}
                                  onChange={(e) => updateItemOptions(item.id, { size: e.target.value })}
                                  className="divine-input !py-2 !px-3 text-sm min-h-[40px] min-w-[140px]"
                                >
                                  {!item.selectedSize && <option value="">Choose…</option>}
                                  {sizesForColour({ sizes: item.options, colors: item.colors }, item.selectedColor).map((o) => {
                                    const opt = getVariantPricing(
                                      { price: item.basePrice ?? item.price, originalPrice: item.baseOriginalPrice, stock: item.productStock ?? item.stock, sizes: item.options, colors: item.colors },
                                      o.label,
                                      item.selectedColor,
                                    );
                                    return (
                                      <option key={o.label} value={o.label} disabled={opt.stock <= 0}>
                                        {o.label} — ₹{opt.price.toLocaleString('en-IN')}
                                        {opt.stock <= 0 ? ' (out of stock)' : ''}
                                      </option>
                                    );
                                  })}
                                </select>
                              </label>
                            ) : (
                              <p className="font-lato text-xs text-[var(--text-mid)]">
                                Option: <span className="text-deep">{item.selectedSize || 'Standard'}</span>
                              </p>
                            )}
                            {item.colors && item.colors.length > 0 ? (
                              <label className="flex flex-col gap-1">
                                <span className="font-cinzel text-[10px] tracking-widest uppercase text-[var(--text-mid)]">Colour</span>
                                <select
                                  value={item.selectedColor ?? ''}
                                  onChange={(e) => updateItemOptions(item.id, { color: e.target.value })}
                                  className="divine-input !py-2 !px-3 text-sm min-h-[40px] min-w-[120px]"
                                >
                                  {!item.selectedColor && <option value="">Choose…</option>}
                                  {item.colors.map((c) => (
                                    <option key={c.label} value={c.label}>{c.label}</option>
                                  ))}
                                </select>
                              </label>
                            ) : (
                              item.selectedColor && (
                                <p className="font-lato text-xs text-[var(--text-mid)]">
                                  Colour: <span className="text-deep">{item.selectedColor}</span>
                                </p>
                              )
                            )}
                          </div>

                          <div className="flex items-center gap-3 mt-3">
                            <div className="flex items-center border border-[var(--border)]" role="group" aria-label={`Quantity of ${item.name}`}>
                              <button onClick={() => updateQuantity(item.id, item.quantity - 1)} disabled={item.quantity <= 1} className="w-10 h-10 flex items-center justify-center hover:bg-gold/10 disabled:opacity-40 disabled:cursor-not-allowed" aria-label={`Decrease quantity of ${item.name}`}>
                                <Minus size={12} aria-hidden="true" />
                              </button>
                              <span className="px-3 font-cinzel text-sm" aria-live="polite">{item.quantity}</span>
                              <button
                                onClick={() => updateQuantity(item.id, item.quantity + 1)}
                                disabled={item.quantity >= item.stock}
                                className="w-10 h-10 flex items-center justify-center hover:bg-gold/10 disabled:opacity-40 disabled:cursor-not-allowed"
                                aria-label={`Increase quantity of ${item.name}`}
                              >
                                <Plus size={12} aria-hidden="true" />
                              </button>
                            </div>
                            <button onClick={() => removeItem(item.id)} className="w-10 h-10 flex items-center justify-center text-red-500 hover:text-red-700" aria-label={`Remove ${item.name} from cart`}>
                              <Trash2 size={15} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                        <span className="font-cinzel text-sm font-bold text-gold-dark flex-shrink-0" aria-live="polite">
                          ₹{(item.price * item.quantity).toLocaleString('en-IN')}
                        </span>
                      </li>
                      );
                    })}
                  </ul>

                  {/* Coupon */}
                  <div className="mt-5">{couponSection}</div>

                  <button
                    onClick={() => {
                      if (checkoutItems.length === 0) {
                        toast.error('Select at least one item to continue');
                        return;
                      }
                      const missing = checkoutItems.find(
                        (i) => (i.options?.length && !i.selectedSize) || (i.colors?.length && !i.selectedColor),
                      );
                      if (missing) {
                        toast.error(`Please choose an option for "${missing.name}"`);
                        return;
                      }
                      trackOnce('checkout-started', 'checkout_started', { cartValue: sub });
                      setStep('Address');
                    }}
                    className="btn-gold w-full mt-5"
                  >
                    Continue to Address →
                  </button>
                </motion.div>
              )}

              {/* ── STEP 2: Address ── */}
              {step === 'Address' && (
                <motion.div key="address" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                  <h2 className="font-cinzel text-base font-semibold text-deep mb-4">Shipping Address</h2>
                  <div className="bg-white border border-[var(--border)] p-6 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {[
                        { label: 'Full Name *', key: 'fullName', placeholder: 'Your Name', autoComplete: 'name', type: 'text' },
                        { label: 'Mobile Number *', key: 'phone', placeholder: '10-digit number', autoComplete: 'tel-national', type: 'tel' },
                      ].map(({ label, key, placeholder, autoComplete, type }) => (
                        <div key={key}>
                          <label htmlFor={`addr-${key}`} className="font-cinzel text-[9px] tracking-widest uppercase text-[var(--text-mid)] block mb-1">{label}</label>
                          <input
                            id={`addr-${key}`}
                            type={type}
                            autoComplete={autoComplete}
                            maxLength={key === 'phone' ? 10 : 100}
                            value={address[key as keyof Address] || ''}
                            onChange={(e) => setAddress((p) => ({ ...p, [key]: e.target.value }))}
                            className="divine-input"
                            placeholder={placeholder}
                          />
                        </div>
                      ))}
                    </div>
                    <div>
                      <label htmlFor="addr-line1" className="font-cinzel text-[9px] tracking-widest uppercase text-[var(--text-mid)] block mb-1">Address Line 1 *</label>
                      <input
                        id="addr-line1"
                        autoComplete="address-line1"
                        value={address.line1}
                        onChange={(e) => setAddress((p) => ({ ...p, line1: e.target.value }))}
                        className="divine-input"
                        placeholder="House no, Street, Area"
                      />
                    </div>
                    <div>
                      <label htmlFor="addr-line2" className="font-cinzel text-[9px] tracking-widest uppercase text-[var(--text-mid)] block mb-1">Address Line 2 (Optional)</label>
                      <input
                        id="addr-line2"
                        autoComplete="address-line2"
                        value={address.line2 || ''}
                        onChange={(e) => setAddress((p) => ({ ...p, line2: e.target.value }))}
                        className="divine-input"
                        placeholder="Landmark, Floor, etc."
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      {[
                        { label: 'City *', key: 'city', autoComplete: 'address-level2' },
                        { label: 'State *', key: 'state', autoComplete: 'address-level1' },
                        { label: 'Pincode *', key: 'pincode', autoComplete: 'postal-code' },
                      ].map(({ label, key, autoComplete }) => (
                        <div key={key}>
                          <label htmlFor={`addr-${key}`} className="font-cinzel text-[9px] tracking-widest uppercase text-[var(--text-mid)] block mb-1">{label}</label>
                          <input
                            id={`addr-${key}`}
                            autoComplete={autoComplete}
                            inputMode={key === 'pincode' ? 'numeric' : undefined}
                            value={address[key as keyof Address] || ''}
                            onChange={(e) => setAddress((p) => ({ ...p, [key]: e.target.value }))}
                            className="divine-input"
                            maxLength={key === 'pincode' ? 6 : undefined}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="flex gap-3 mt-5">
                    <button onClick={() => setStep('Cart')} className="btn-outline-gold flex-1">← Back</button>
                    <button
                      onClick={() => {
                        const { fullName, phone, line1, city, state, pincode } = address;
                        if (!fullName || !phone || !line1 || !city || !state || !pincode) {
                          return toast.error('Please fill all required fields');
                        }
                        if (!/^\d{6}$/.test(pincode)) return toast.error('Invalid pincode');
                        if (!/^[6-9]\d{9}$/.test(phone)) return toast.error('Enter a valid 10-digit mobile number');
                        setPendingPayment(null);
                        void placeOrder('online');
                      }}
                      disabled={placing}
                      className="btn-gold flex-1 disabled:opacity-60"
                    >
                      {placing || pendingPayment ? 'Opening secure payment…' : 'Continue to Payment →'}
                    </button>
                  </div>
                  {pendingPayment && (
                    <div className="hidden">
                      <CashfreeCheckout
                        key={pendingPayment.orderId}
                        orderId={pendingPayment.orderId}
                        phone={address.phone}
                        isGuest={!user}
                        initialGuestProof={pendingPayment.guestProof}
                        onDismiss={() => setStep('Payment')}
                        onComplete={() => {
                          clearSelectedFromCart();
                          router.push(`/confirmation?orderId=${encodeURIComponent(pendingPayment.orderId)}`);
                        }}
                      />
                    </div>
                  )}
                </motion.div>
              )}

              {/* ── STEP 3: Payment ── */}
              {step === 'Payment' && (
                <motion.div key="payment" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                    <>
                      <h2 className="font-cinzel text-base font-semibold text-deep mb-4">Payment</h2>

                      {sub < COD_MINIMUM_ORDER_VALUE ? (
                        <p className="mt-3 p-3 bg-gold/5 border border-gold/20 font-lato text-xs text-deep" role="status">
                          Cash on Delivery is available for orders of ₹{COD_MINIMUM_ORDER_VALUE} or more.
                        </p>
                      ) : (
                        <p className="mt-3 p-3 bg-gold/5 border border-gold/20 font-lato text-xs text-deep">
                          Cash on Delivery orders include a ₹{COD_DELIVERY_CHARGE} delivery charge, added in the Cashfree payment window.
                        </p>
                      )}

                      <div className="flex items-center gap-3 mt-4 p-3 bg-green-50 border border-green-200">
                        <ShieldCheck size={16} className="text-green-600" />
                        <span className="font-lato text-xs text-green-700">
                          Cashfree securely offers UPI, card, net banking, Cash on Delivery and other payment methods.
                        </span>
                      </div>

                      <div className="mt-4 p-3 bg-gold/5 border border-gold/20 font-lato text-xs text-deep">
                        {couponData
                          ? `Coupon ${couponData.code} is applied — ${couponData.message}`
                          : 'Have a coupon code? Apply it below to save on your order.'}
                      </div>
                      <div className="mt-2">{couponSection}</div>

                      <div className="flex items-center gap-3 mt-4 p-3 bg-green-50 border border-green-200">
                        <ShieldCheck size={16} className="text-green-600" />
                        <span className="font-lato text-xs text-green-700">
                          Secure checkout powered by Cashfree. Your payment is verified before your order is confirmed.
                        </span>
                      </div>

                      <div className="mt-5 bg-white border border-[var(--border)] p-6">
                        <h3 className="font-cinzel text-sm font-semibold text-deep mb-3">Pay with Cashfree (UPI, Cards, Net Banking, Cash on Delivery)</h3>
                        {pendingPayment ? (
                          <CashfreeCheckout
                            key={pendingPayment.orderId}
                            orderId={pendingPayment.orderId}
                            phone={address.phone}
                            isGuest={!user}
                            initialGuestProof={pendingPayment.guestProof}
                            autoStart={false}
                            onComplete={() => {
                              clearSelectedFromCart();
                              router.push(`/confirmation?orderId=${encodeURIComponent(pendingPayment.orderId)}`);
                            }}
                          />
                        ) : (
                          <button type="button" onClick={() => void placeOrder('online')} disabled={placing} className="btn-gold w-full disabled:opacity-60">
                            {placing ? 'Opening secure payment…' : 'Pay now'}
                          </button>
                        )}
                      </div>

                      <div className="flex gap-3 mt-5">
                        <button onClick={() => setStep('Address')} className="btn-outline-gold flex-1">← Back</button>
                      </div>
                    </>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Order Summary Sidebar */}
          <div className="lg:col-span-1">
            <div className="bg-white border border-[var(--border)] p-6 sticky top-20 md:top-24">
              <h3 className="font-cinzel text-sm font-semibold text-deep mb-4">Order Summary</h3>
              <div className="space-y-2 text-sm font-lato text-[var(--text-mid)] divide-y divide-[var(--border)]">
                <div className="pb-2 space-y-1">
                  <div className="flex justify-between"><span>Subtotal</span><span>₹{summarySub.toLocaleString('en-IN')}</span></div>
                  <div className="flex justify-between"><span>Delivery</span><span className={delivery === 0 ? 'text-green-600' : ''}>{delivery === 0 ? 'FREE' : `+₹${delivery}`}</span></div>
                  {couponDiscount > 0 && <div className="flex justify-between text-green-600"><span>Coupon discount</span><span>-₹{couponDiscount}</span></div>}
                  {prepaidDiscount > 0 && <div className="flex justify-between text-green-600"><span>Prepaid discount</span><span>-₹{prepaidDiscount}</span></div>}
                </div>
                <div className="pt-3 flex justify-between font-cinzel font-bold text-gold-dark">
                  <span>Total</span><span>₹{total.toLocaleString('en-IN')}</span>
                </div>
              </div>
              {paymentMethod === 'online' && FREE_DELIVERY_THRESHOLD > 0 && sub < FREE_DELIVERY_THRESHOLD && (
                <div className="mt-4 p-3 bg-gold/5 border border-gold/20">
                  <div className="flex items-center gap-2 mb-1">
                    <Truck size={13} className="text-gold" />
                    <span className="font-cinzel text-[9px] tracking-widest uppercase text-gold">
                      Add ₹{FREE_DELIVERY_THRESHOLD - sub} for free delivery
                    </span>
                  </div>
                  <div className="h-1.5 bg-gold/10 rounded-full">
                    <div
                      className="h-full bg-gold rounded-full transition-all"
                      style={{ width: `${Math.min((sub / FREE_DELIVERY_THRESHOLD) * 100, 100)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      </div>
      <Footer settings={null} />
    </>
  );
}
