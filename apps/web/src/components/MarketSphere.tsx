'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  AlertCircle, ArrowDownWideNarrow, ArrowLeft, ArrowRight, BadgeCheck, BarChart3, Boxes,
  Check, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Clock3, CreditCard,
  Edit3, Headphones, Heart, LayoutDashboard, LoaderCircle, LockKeyhole, LogOut, Mail, Menu,
  Minus, Package, Plus, ReceiptText, RefreshCw, RotateCcw, Search, ShieldCheck,
  ShoppingBag, Sparkles, Star, Store, Trash2, Truck, Users, Warehouse, X,
} from 'lucide-react';
import { api, ApiError, API_HEALTH_CHECK_ATTEMPTS, loadToken, money, setToken, setUnauthorizedHandler, waitForApi } from '@/lib/api';

type User = { id: string; email: string; role: string; fullName?: string; full_name?: string };
type Product = {
  id: string; name: string; description: string; category: string; seller_id: string;
  seller_name?: string; sku_id: string; sku_code: string; price: string; currency: string;
  available_quantity: number;
};
type PageResponse = { products: Product[]; page: { limit: number; offset: number; total: number } };
type Notice = { kind: 'success' | 'error'; text: string };
type ProductDetails = { product: Product; variants: any[]; reviews: any[] };

const DEMO_ROLES = [
  { role: 'customer', title: 'Customer', detail: 'Discover and order products', icon: ShoppingBag },
  { role: 'seller', title: 'Seller', detail: 'Manage your storefront', icon: Store },
  { role: 'warehouse', title: 'Warehouse', detail: 'Pack and ship orders', icon: Warehouse },
  { role: 'support', title: 'Support', detail: 'Resolve customer requests', icon: Headphones },
  { role: 'admin', title: 'Admin', detail: 'Oversee the marketplace', icon: ShieldCheck },
];
const VISIBLE_DEMO_ROLES = process.env.NODE_ENV === 'production'
  ? DEMO_ROLES.filter(({ role }) => role === 'customer' || role === 'seller')
  : DEMO_ROLES;
const ROLE_HOME: Record<string, string> = {
  customer: '/', seller: '/seller', warehouse: '/warehouse', support: '/support', admin: '/admin',
};
const ROLE_LABEL: Record<string, string> = Object.fromEntries(DEMO_ROLES.map((role) => [role.role, role.title]));

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}
function normalizeUser(user: any): User {
  return { ...user, fullName: user?.fullName || user?.full_name || 'MarketSphere member' };
}
function cents(value: string | number) {
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole || '0') * 100n + BigInt((fraction + '00').slice(0, 2));
}
function fromCents(value: bigint) {
  const whole = value / 100n;
  const fraction = String(value % 100n).padStart(2, '0');
  return `${whole}.${fraction}`;
}
function subtotalOf(items: any[]) {
  return fromCents(items.reduce((total, item) => total + cents(item.price) * BigInt(item.quantity), 0n));
}

function Spinner() {
  return <LoaderCircle className="spin" size={20} aria-label="Loading" />;
}
function SkeletonGrid() {
  return <div className="product-grid">{[1, 2, 3, 4].map((item) => <div className="product-skeleton" key={item}><div className="skeleton-art" /><div className="skeleton-line" /><div className="skeleton-line short" /></div>)}</div>;
}
function EmptyState({ title, detail, action }: { title: string; detail: string; action?: React.ReactNode }) {
  return <div className="empty-state"><div className="empty-icon"><Package size={23} /></div><h3>{title}</h3><p>{detail}</p>{action}</div>;
}
function ErrorState({ text, retry }: { text: string; retry?: () => void }) {
  return <div className="error-state"><AlertCircle size={19} /><span>{text}</span>{retry && <button className="text-button" onClick={retry}>Try again</button>}</div>;
}
function StatusPill({ status }: { status: string }) {
  return <span className={`status-pill status-${status.replace(/[^a-z]/gi, '-').toLowerCase()}`}>{status.replaceAll('_', ' ')}</span>;
}

function ProductTile({ product, onOpen, onAdd, canAdd = false }: {
  product: Product; onOpen: () => void; onAdd?: () => void; canAdd?: boolean;
}) {
  return (
    <article className="product-card">
      <button className="product-art" onClick={onOpen} aria-label={`View ${product.name}`}>
        <div className={`art-orb art-${(product.category || 'general').toLowerCase().replace(/[^a-z]/g, '')}`}>
          <Package size={38} strokeWidth={1.4} />
        </div>
        <span className="art-category">{product.category || 'Featured'}</span>
      </button>
      <div className="product-info">
        <div className="product-category">{product.category || 'MarketSphere edit'}</div>
        <button className="product-title" onClick={onOpen}>{product.name}</button>
        <div className="product-seller">{product.seller_name || `Store ${product.seller_id.slice(0, 7)}`}</div>
        <div className="product-card-bottom">
          <strong>{money(product.price, product.currency || 'INR')}</strong>
          {canAdd && onAdd && <button className="icon-button add-small" onClick={onAdd} aria-label={`Add ${product.name} to cart`}><Plus size={17} /></button>}
        </div>
      </div>
    </article>
  );
}

export default function MarketSphere() {
  const router = useRouter();
  const pathname = usePathname() || '/';
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [cartCount, setCartCount] = useState(0);
  const [searchText, setSearchText] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);

  const showNotice = useCallback((text: string, kind: Notice['kind'] = 'success') => {
    setNotice({ text, kind });
    window.setTimeout(() => setNotice((current) => current?.text === text ? null : current), 3600);
  }, []);
  const navigate = useCallback((path: string) => {
    setMobileOpen(false);
    router.push(path);
  }, [router]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setToken(null);
      setUser(null);
      showNotice('Your session expired. Please sign in again.', 'error');
    });
    return () => setUnauthorizedHandler(null);
  }, [showNotice]);

  useEffect(() => {
    let active = true;
    if (!loadToken()) { setReady(true); return () => { active = false; }; }
    api<{ user: User }>('/auth/me')
      .then((result) => { if (active) setUser(normalizeUser(result.user)); })
      .catch(() => { setToken(null); })
      .finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (user?.role !== 'customer') { setCartCount(0); return; }
    api<{ items: any[] }>('/cart').then((result) => {
      setCartCount(result.items.reduce((sum, item) => sum + Number(item.quantity), 0));
    }).catch(() => setCartCount(0));
  }, [user, pathname]);

  const signIn = useCallback((result: any) => {
    setToken(result.accessToken);
    const nextUser = normalizeUser(result.user);
    setUser(nextUser);
    navigate(ROLE_HOME[nextUser.role] || '/');
  }, [navigate]);
  const signOut = async () => {
    if (user && !user.email.endsWith('@marketsphere.demo')) {
      api('/auth/logout-all', { method: 'POST' }).catch(() => undefined);
    }
    setToken(null);
    setUser(null);
    setCartCount(0);
    navigate('/');
    showNotice('You are signed out.');
  };
  const addToCart = async (skuId: string) => {
    if (!user) { navigate('/login'); return; }
    if (user.role !== 'customer') { showNotice('Sign in as a customer to add items to your cart.', 'error'); return; }
    try {
      await api(`/cart/items/${skuId}`, { method: 'PUT', body: { quantity: 1 } });
      setCartCount((count) => count + 1);
      showNotice('Added to your cart.');
    } catch (error) { showNotice(errorText(error), 'error'); }
  };
  const openProduct = (id: string) => navigate(`/products/${id}`);
  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const query = searchText.trim();
    navigate(query ? `/products?q=${encodeURIComponent(query)}` : '/products');
  };
  const isPublic = pathname === '/' || pathname === '/login' || pathname === '/products' || pathname.startsWith('/products/');
  const activeSection = pathname === '/' ? 'shop' : pathname.split('/')[1] || 'shop';
  const routes = [
    { key: 'shop', label: 'Shop', path: '/', roles: ['customer'] },
    { key: 'products', label: 'Discover', path: '/products', roles: ['customer'] },
    { key: 'orders', label: 'My orders', path: '/orders', roles: ['customer'] },
    { key: 'seller', label: 'Seller studio', path: '/seller', roles: ['seller'] },
    { key: 'warehouse', label: 'Fulfillment', path: '/warehouse', roles: ['warehouse'] },
    { key: 'support', label: 'Support desk', path: '/support', roles: ['support'] },
    { key: 'admin', label: 'Admin', path: '/admin', roles: ['admin'] },
  ];

  if (!ready) return <div className="full-loading"><div className="brand-mark"><Store size={22} /></div><span>MarketSphere</span><Spinner /></div>;

  const productDetail = pathname.match(/^\/products\/([^/]+)$/);
  const orderDetail = pathname.match(/^\/orders\/([^/]+)$/);
  const sectionAllowed = (path: string) => {
    if (path === 'orders' || path === 'cart') return user?.role === 'customer';
    if (path === 'seller') return user?.role === 'seller';
    if (path === 'warehouse') return user?.role === 'warehouse' || user?.role === 'admin';
    if (path === 'support') return user?.role === 'support' || user?.role === 'admin';
    if (path === 'admin') return user?.role === 'admin';
    return true;
  };
  let content: React.ReactNode;
  if (!user && !isPublic) {
    content = <SignIn onComplete={signIn} showNotice={showNotice} />;
  } else if (pathname === '/login') {
    content = <SignIn onComplete={signIn} showNotice={showNotice} />;
  } else if (productDetail) {
    content = <ProductDetailPage id={decodeURIComponent(productDetail[1])} user={user} navigate={navigate} addToCart={addToCart} />;
  } else if (pathname === '/products') {
    content = <ProductListing navigate={navigate} openProduct={openProduct} addToCart={addToCart} />;
  } else if (pathname === '/cart') {
    content = user?.role === 'customer' ? <CartPage navigate={navigate} showNotice={showNotice} /> : <NoAccess />;
  } else if (pathname === '/orders' || orderDetail) {
    content = sectionAllowed('orders') ? <OrdersPage orderId={orderDetail?.[1]} showNotice={showNotice} navigate={navigate} /> : <NoAccess />;
  } else if (pathname === '/seller') {
    content = sectionAllowed('seller') ? <SellerWorkspace showNotice={showNotice} /> : <NoAccess />;
  } else if (pathname === '/warehouse') {
    content = sectionAllowed('warehouse') ? <WarehouseWorkspace showNotice={showNotice} /> : <NoAccess />;
  } else if (pathname === '/support') {
    content = sectionAllowed('support') ? <SupportWorkspace showNotice={showNotice} /> : <NoAccess />;
  } else if (pathname === '/admin') {
    content = sectionAllowed('admin') ? <AdminWorkspace showNotice={showNotice} /> : <NoAccess />;
  } else {
    content = <LandingPage navigate={navigate} openProduct={openProduct} addToCart={addToCart} />;
  }

  return (
    <div className="app-shell">
      <div className="announcement"><Sparkles size={14} /> Thoughtful finds from independent stores <span>·</span> A smarter way to shop</div>
      <header className="topbar">
        <div className="topbar-inner">
          <button className="brand" onClick={() => navigate('/')} aria-label="MarketSphere home">
            <span className="brand-mark"><Store size={21} strokeWidth={2.2} /></span>
            <span>market<span>sphere</span></span>
          </button>
          <form className="global-search" onSubmit={submitSearch}>
            <Search size={18} />
            <input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Search products, makers, and more" aria-label="Search products" />
            <button type="submit" className="search-submit">Search</button>
          </form>
          <div className="topbar-actions">
            {user?.role === 'customer' && <button className="header-icon cart-icon" aria-label="Shopping cart" onClick={() => navigate('/cart')}><ShoppingBag size={20} />{cartCount > 0 && <span className="cart-count">{cartCount}</span>}</button>}
            {user ? (
              <div className="account-menu">
                <span className="avatar">{(user.fullName || 'M').slice(0, 1).toUpperCase()}</span>
                <span className="account-name">{user.fullName?.split(' ')[0]}</span>
                <span className="role-tag">{ROLE_LABEL[user.role] || user.role}</span>
                <button className="header-icon signout-icon" onClick={signOut} aria-label="Sign out"><LogOut size={18} /></button>
              </div>
            ) : <button className="button button-outline sign-in-button" onClick={() => navigate('/login')}>Sign in <ArrowRight size={16} /></button>}
            <button className="mobile-menu" onClick={() => setMobileOpen(!mobileOpen)} aria-label="Toggle menu">{mobileOpen ? <X size={21} /> : <Menu size={21} />}</button>
          </div>
        </div>
        <nav className={`main-nav ${mobileOpen ? 'mobile-open' : ''}`} aria-label="Main navigation">
          <div className="nav-inner">
            {routes.filter((route) => route.roles.includes(user?.role || 'customer')).map((route) => (
              <button key={route.key} className={activeSection === route.key ? 'nav-link active' : 'nav-link'} onClick={() => navigate(route.path)}>{route.label}</button>
            ))}
            {!user && <button className={activeSection === 'products' ? 'nav-link active' : 'nav-link'} onClick={() => navigate('/products')}>Discover</button>}
            <div className="nav-spacer" />
            <span className="nav-trust"><ShieldCheck size={15} /> Secure checkout</span>
          </div>
        </nav>
      </header>
      <main className="content-wrap">{content}</main>
      <footer className="site-footer"><span>market<span className="footer-violet">sphere</span></span><span>Independent finds. Thoughtfully delivered.</span><span>© MarketSphere</span></footer>
      {notice && <div className={`toast toast-${notice.kind}`} role="status"><span className="toast-icon">{notice.kind === 'success' ? <CircleCheck size={18} /> : <AlertCircle size={18} />}</span>{notice.text}<button onClick={() => setNotice(null)} aria-label="Dismiss notification"><X size={16} /></button></div>}
    </div>
  );
}

function SignIn({ onComplete, showNotice }: { onComplete: (result: any) => void; showNotice: (text: string, kind?: Notice['kind']) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [fields, setFields] = useState({ email: '', password: '', fullName: '' });
  const [busyRole, setBusyRole] = useState('');
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(false);
  const [wakeAttempt, setWakeAttempt] = useState(1);
  const [error, setError] = useState('');
  const update = (key: keyof typeof fields) => (event: React.ChangeEvent<HTMLInputElement>) => setFields({ ...fields, [key]: event.target.value });
  const checkApi = async () => {
    setWaking(true);
    try { await waitForApi((attempt) => setWakeAttempt(attempt)); }
    finally { setWaking(false); }
  };
  const demoLogin = async (role: string) => {
    setError(''); setBusyRole(role);
    try {
      await checkApi();
      const result = await api('/auth/marketplace-demo-login', { method: 'POST', body: { role } });
      onComplete(result);
      showNotice(`Welcome to MarketSphere, ${ROLE_LABEL[role]}.`);
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusyRole(''); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await checkApi();
      if (mode === 'register') {
        await api('/auth/register', { method: 'POST', body: { email: fields.email, fullName: fields.fullName, password: fields.password } });
      }
      const result = await api('/auth/login', { method: 'POST', body: { email: fields.email, password: fields.password } });
      if (result.mfaRequired) throw new Error('This account requires MFA, which is not supported in this marketplace sign-in form.');
      onComplete(result);
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  };
  return (
    <div className="auth-layout">
      <section className="auth-story">
        <div className="eyebrow"><span className="eyebrow-dot" /> THE GOOD FINDS LIVE HERE</div>
        <h1>Meet your next<br /><em>favorite thing.</em></h1>
        <p>Discover independent makers, considered essentials, and the stories behind what you bring home.</p>
        <div className="auth-proof"><div className="proof-avatar-stack"><i>M</i><i>A</i><i>J</i></div><span>Small shops. Good things. <strong>One marketplace.</strong></span></div>
        <div className="auth-deco"><div className="deco-orbit orbit-one" /><div className="deco-orbit orbit-two" /><div className="deco-spark"><Sparkles size={30} /></div></div>
      </section>
      <section className="auth-card">
        <div className="auth-heading"><div className="brand-mark"><Store size={20} /></div><div><h2>{mode === 'login' ? 'Welcome back' : 'Join MarketSphere'}</h2><p>{mode === 'login' ? 'Sign in to your account to continue.' : 'Create your customer account.'}</p></div></div>
        <form onSubmit={submit} className="form-stack">
          {mode === 'register' && <label>Full name<input value={fields.fullName} onChange={update('fullName')} required minLength={2} placeholder="Your name" /></label>}
          <label>Email address<input type="email" autoComplete="username" value={fields.email} onChange={update('email')} required placeholder="you@example.com" /></label>
          <label>Password<input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={fields.password} onChange={update('password')} required minLength={mode === 'register' ? 10 : 1} placeholder={mode === 'register' ? 'At least 10 characters' : 'Enter your password'} /></label>
          {error && <ErrorState text={error} />}
          {waking && <p className="muted" role="status" aria-live="polite"><Spinner /> Waking the server (health check {wakeAttempt} of {API_HEALTH_CHECK_ATTEMPTS}). This can take around 50 seconds.</p>}
          <button className="button button-primary full-button" disabled={busy}>{busy ? <><Spinner /> {waking ? 'Waking server…' : 'Please wait'}</> : <>{mode === 'login' ? 'Sign in' : 'Create account'} <ArrowRight size={17} /></>}</button>
        </form>
        <div className="auth-toggle">{mode === 'login' ? 'New to MarketSphere?' : 'Already have an account?'} <button onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>{mode === 'login' ? 'Create an account' : 'Sign in'}</button></div>
        {mode === 'login' && <div className="demo-access"><div className="demo-divider"><span>OR EXPLORE A DEMO</span></div><p>One click into a seeded role. Demo access never creates accounts.</p><div className="demo-role-grid">
          {VISIBLE_DEMO_ROLES.map(({ role, title, detail, icon: Icon }) => <button key={role} className="demo-role" disabled={!!busyRole} onClick={() => demoLogin(role)}>
            <span className="demo-role-icon"><Icon size={18} /></span><span><strong>{title}</strong><small>{detail}</small></span>{busyRole === role ? <Spinner /> : <ArrowRight size={15} />}
          </button>)}
        </div></div>}
        <div className="auth-privacy"><LockKeyhole size={13} /> Your account, your data. Payments are simulated for this demo.</div>
      </section>
    </div>
  );
}

function LandingPage({ navigate, openProduct, addToCart }: { navigate: (path: string) => void; openProduct: (id: string) => void; addToCart: (skuId: string) => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [featuredProducts, setFeaturedProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const fetchProducts = useCallback(() => {
    setLoading(true);
    api<PageResponse>('/products?limit=100&sort=newest')
      .then(async (result) => {
        setProducts(result.products);
        try {
          const recommendations = await api<{ products: Product[] }>('/recommendations?limit=4');
          setFeaturedProducts(recommendations.products);
        } catch {
          setFeaturedProducts(result.products.slice(0, 4));
        }
        setError('');
      })
      .catch((reason) => setError(errorText(reason)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { fetchProducts(); }, [fetchProducts]);
  const categories = useMemo(() => Array.from(new Set(products.map((product) => product.category).filter(Boolean)), (category) => category), [products]);
  const submit = (event: FormEvent) => { event.preventDefault(); navigate(query.trim() ? `/products?q=${encodeURIComponent(query.trim())}` : '/products'); };
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> A MARKETPLACE WITH A LITTLE MORE MEANING</div>
          <h1>Good things,<br /><em>found together.</em></h1>
          <p>Meet independent makers, thoughtful essentials, and pieces you’ll keep coming back to.</p>
          <form className="hero-search" onSubmit={submit}><Search size={19} /><input placeholder="What are you looking for?" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search all products" /><button className="button button-primary">Explore <ArrowRight size={17} /></button></form>
          <div className="hero-note"><ShieldCheck size={16} /> Good finds from independent stores</div>
        </div>
        <div className="hero-art" aria-hidden="true"><div className="hero-blob blob-a" /><div className="hero-blob blob-b" /><div className="hero-sun" /><div className="hero-object object-main"><ShoppingBag size={76} strokeWidth={1.1} /></div><div className="hero-object object-small"><Sparkles size={30} /></div><div className="hero-sticker"><span>made with</span><strong>intention</strong><Heart size={16} fill="currentColor" /></div><div className="hero-art-caption">THE MARKET EDIT · VOL. 01</div></div>
      </section>
      <section className="trust-row"><div><ShieldCheck size={19} /><span><strong>Thoughtfully curated</strong><small>Quality over everything</small></span></div><div><Store size={19} /><span><strong>Independent sellers</strong><small>Small shops, big heart</small></span></div><div><Truck size={19} /><span><strong>Made for your everyday</strong><small>Easy, reliable delivery</small></span></div><div><RefreshCw size={19} /><span><strong>Here when you need us</strong><small>People-first support</small></span></div></section>
      <section className="section-block">
        <div className="section-heading"><div><div className="eyebrow">A PLACE TO BEGIN</div><h2>Explore by category</h2><p>Find the little corner that feels like you.</p></div><button className="text-button" onClick={() => navigate('/products')}>View everything <ArrowRight size={16} /></button></div>
        {loading ? <div className="category-skeletons">{[1, 2, 3, 4].map((item) => <div className="category-skeleton" key={item} />)}</div>
          : error ? <ErrorState text={error} retry={fetchProducts} />
            : categories.length ? <div className="category-grid">{categories.slice(0, 6).map((category, index) => <button className={`category-card category-${index % 6}`} key={category} onClick={() => navigate(`/products?category=${encodeURIComponent(category)}`)}><span className="category-illustration"><Package size={25} /></span><strong>{category}</strong><span>Explore the edit <ArrowRight size={14} /></span></button>)}</div>
              : <EmptyState title="A fresh edit is on its way" detail="Check back soon for thoughtfully selected categories." />}
      </section>
      <section className="section-block featured-section">
        <div className="section-heading"><div><div className="eyebrow">GOOD THINGS, RIGHT NOW</div><h2>Popular picks</h2><p>A few well-loved finds from our independent stores.</p></div><button className="text-button" onClick={() => navigate('/products')}>Shop all products <ArrowRight size={16} /></button></div>
        {loading ? <SkeletonGrid /> : error ? <ErrorState text={error} retry={fetchProducts} /> : featuredProducts.length ? <div className="product-grid">{featuredProducts.map((product) => <ProductTile key={product.id} product={product} onOpen={() => openProduct(product.id)} onAdd={() => addToCart(product.sku_id)} canAdd />)}</div> : <EmptyState title="The shelves are warming up" detail="Our sellers will be adding new finds soon." />}
      </section>
      <section className="seller-callout"><div className="seller-callout-icon"><Store size={25} /></div><div><div className="eyebrow">HAVE SOMETHING GOOD?</div><h2>Your shop belongs here.</h2><p>Bring your independent store to people who care about what they buy.</p></div><button className="button button-dark" onClick={() => navigate('/login')}>Meet the seller studio <ArrowRight size={17} /></button></section>
    </>
  );
}

function ProductListing({ navigate, openProduct, addToCart }: { navigate: (path: string) => void; openProduct: (id: string) => void; addToCart: (skuId: string) => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const pageSize = 12;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setQuery(params.get('q') || '');
    setCategory(params.get('category') || '');
  }, []);
  useEffect(() => {
    api<PageResponse>('/products?limit=100')
      .then((result) => setCategories(Array.from(new Set(result.products.map((item) => item.category).filter(Boolean)))))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: String(pageSize), offset: String(page * pageSize), sort });
      if (query.trim()) params.set('q', query.trim());
      if (category) params.set('category', category);
      setLoading(true);
      api<PageResponse>(`/products?${params}`)
        .then((result) => { if (active) { setProducts(result.products); setTotal(result.page.total); setError(''); } })
        .catch((reason) => { if (active) setError(errorText(reason)); })
        .finally(() => { if (active) setLoading(false); });
    }, 140);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query, category, sort, page]);

  return (
    <section className="catalog-page">
      <div className="breadcrumbs"><button onClick={() => navigate('/')}>Home</button><span>/</span><span>Discover</span></div>
      <div className="catalog-title-row"><div><div className="eyebrow">THE MARKETPLACE</div><h1>Find your next <em>favorite.</em></h1><p>Good things from independent shops, all in one place.</p></div><span className="result-count">{total} {total === 1 ? 'find' : 'finds'}</span></div>
      <div className="catalog-toolbar">
        <label className="catalog-search"><Search size={17} /><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="Search the marketplace" /></label>
        <div className="catalog-filters">
          <label className="select-wrap"><span className="sr-only">Category</span><select value={category} onChange={(event) => { setCategory(event.target.value); setPage(0); }}><option value="">All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}</select><ChevronDown size={16} /></label>
          <label className="select-wrap"><ArrowDownWideNarrow size={16} /><span className="sr-only">Sort products</span><select value={sort} onChange={(event) => { setSort(event.target.value); setPage(0); }}><option value="newest">Newest first</option><option value="price_asc">Price: low to high</option><option value="price_desc">Price: high to low</option></select><ChevronDown size={16} /></label>
        </div>
      </div>
      {loading ? <SkeletonGrid /> : error ? <ErrorState text={error} retry={() => setPage((value) => value)} /> : products.length ? <>
        <div className="product-grid">{products.map((product) => <ProductTile key={product.id} product={product} onOpen={() => openProduct(product.id)} onAdd={() => addToCart(product.sku_id)} canAdd />)}</div>
        <div className="pagination"><span>Showing {page * pageSize + 1}–{Math.min((page + 1) * pageSize, total)} of {total}</span><div><button aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={18} /></button><span>Page {page + 1} of {Math.max(1, Math.ceil(total / pageSize))}</span><button aria-label="Next page" disabled={(page + 1) * pageSize >= total} onClick={() => setPage(page + 1)}><ChevronRight size={18} /></button></div></div>
      </> : <EmptyState title="No finds match just yet" detail="Try another search or clear the filters to see everything." action={<button className="button button-outline" onClick={() => { setQuery(''); setCategory(''); }}>Clear filters</button>} />}
    </section>
  );
}

function ProductDetailPage({ id, user, navigate, addToCart }: { id: string; user: User | null; navigate: (path: string) => void; addToCart: (skuId: string) => void }) {
  const [data, setData] = useState<ProductDetails | null>(null);
  const [selectedSku, setSelectedSku] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const fetchProduct = useCallback(() => {
    setLoading(true);
    api<ProductDetails>(`/products/${id}`).then((result) => {
      setData(result);
      setSelectedSku(result.variants[0]?.id || '');
      setError('');
    }).catch((reason) => setError(errorText(reason))).finally(() => setLoading(false));
  }, [id]);
  useEffect(() => { fetchProduct(); }, [fetchProduct]);
  if (loading) return <div className="detail-skeleton"><div /><div><div className="skeleton-line" /><div className="skeleton-line short" /><div className="skeleton-line" /></div></div>;
  if (error || !data) return <ErrorState text={error || 'Product not found.'} retry={fetchProduct} />;
  const variant = data.variants.find((item) => item.id === selectedSku) || data.variants[0];
  return (
    <section className="product-detail-page">
      <div className="breadcrumbs"><button onClick={() => navigate('/')}>Home</button><span>/</span><button onClick={() => navigate('/products')}>Discover</button><span>/</span><span>{data.product.name}</span></div>
      <div className="detail-layout">
        <div className="detail-art"><div className={`detail-art-shape art-${(data.product.category || 'general').toLowerCase().replace(/[^a-z]/g, '')}`}><Package size={100} strokeWidth={1.2} /></div><span className="detail-art-tag"><Sparkles size={14} /> Independently selected</span></div>
        <div className="detail-info">
          <div className="eyebrow">{data.product.category}</div><h1>{data.product.name}</h1>
          <div className="detail-maker">By <strong>{data.product.seller_name || 'Independent seller'}</strong></div>
          <div className="rating-summary"><span className="stars">{[1, 2, 3, 4, 5].map((star) => <Star key={star} size={15} fill={star <= Math.round(data.reviews.reduce((sum, item) => sum + item.rating, 0) / Math.max(data.reviews.length, 1)) ? 'currentColor' : 'none'} />)}</span><span>{data.reviews.length ? `${data.reviews.length} reviews` : 'New to the marketplace'}</span></div>
          <strong className="detail-price">{money(variant?.price || '0', variant?.currency || 'INR')}</strong>
          <p className="detail-description">{data.product.description || 'A thoughtfully made find from one of our independent stores.'}</p>
          <label className="variant-label">Choose an option</label><div className="variant-list">{data.variants.map((item) => <button key={item.id} className={`variant-option ${selectedSku === item.id ? 'selected' : ''}`} onClick={() => setSelectedSku(item.id)}>{item.sku_code}{item.attributes && Object.keys(item.attributes).length > 0 && <span>{Object.values(item.attributes).join(' · ')}</span>}</button>)}</div>
          <div className={`stock-note ${variant?.available_quantity > 0 ? 'stock-available' : 'stock-empty'}`}>{variant?.available_quantity > 0 ? <><CircleCheck size={16} /> In stock · {variant.available_quantity} available</> : <><AlertCircle size={16} /> Currently out of stock</>}</div>
          <button className="button button-primary detail-add" disabled={!variant || variant.available_quantity < 1} onClick={() => addToCart(variant.id)}><ShoppingBag size={18} />{user?.role === 'customer' ? 'Add to bag' : 'Sign in to shop'}<ArrowRight size={17} /></button>
          {!user && <button className="text-button detail-signin" onClick={() => navigate('/login')}>Sign in or explore a demo account</button>}
          <div className="detail-perks"><div><Truck size={17} /><span>Reliable delivery</span></div><div><RotateCcw size={17} /><span>Easy return requests</span></div><div><ShieldCheck size={17} /><span>Secure mock checkout</span></div></div>
        </div>
      </div>
      <section className="reviews-section"><div className="section-heading"><div><div className="eyebrow">CUSTOMER NOTES</div><h2>Reviews & stories</h2></div></div>
        {data.reviews.length ? <div className="review-grid">{data.reviews.map((review) => <article className="review-card" key={review.id}><div className="review-top"><strong>{review.reviewer}</strong><span>{new Date(review.created_at).toLocaleDateString()}</span></div><div className="stars">{[1, 2, 3, 4, 5].map((star) => <Star key={star} size={14} fill={star <= review.rating ? 'currentColor' : 'none'} />)}</div><p>{review.body || 'A verified customer shared their experience.'}</p></article>)}</div>
          : <EmptyState title="The first review is still waiting" detail="Reviews are available to customers after a completed purchase." />}
      </section>
    </section>
  );
}

function CartPage({ navigate, showNotice }: { navigate: (path: string) => void; showNotice: (text: string, kind?: Notice['kind']) => void }) {
  const [items, setItems] = useState<any[]>([]);
  const [coupon, setCoupon] = useState('');
  const [couponValid, setCouponValid] = useState(false);
  const [payment, setPayment] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(() => {
    setLoading(true);
    api<{ items: any[] }>('/cart').then((result) => { setItems(result.items); setError(''); }).catch((reason) => setError(errorText(reason))).finally(() => setLoading(false));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const subtotal = useMemo(() => subtotalOf(items), [items]);
  const changeQuantity = async (skuId: string, quantity: number) => {
    try {
      if (quantity < 1) await api(`/cart/items/${skuId}`, { method: 'DELETE' });
      else await api(`/cart/items/${skuId}`, { method: 'PUT', body: { quantity } });
      refresh();
    } catch (reason) { showNotice(errorText(reason), 'error'); }
  };
  const applyCoupon = async () => {
    if (!coupon.trim()) return;
    try {
      await api(`/coupons/${encodeURIComponent(coupon.trim())}`);
      setCouponValid(true);
      showNotice('Coupon applied. The final discount will be shown on your order.');
    } catch (reason) { setCouponValid(false); showNotice(errorText(reason), 'error'); }
  };
  const checkout = async () => {
    setBusy(true);
    try {
      const result = await api('/checkout', { method: 'POST', body: couponValid ? { couponCode: coupon.trim() } : {} });
      setPayment(result);
      showNotice('Order reserved. Complete the mock payment to confirm.');
    } catch (reason) { showNotice(errorText(reason), 'error'); }
    finally { setBusy(false); }
  };
  const pay = async () => {
    if (!payment?.payment?.id) return;
    setBusy(true);
    try {
      await api(`/payments/${payment.payment.id}/mock-event`, { method: 'POST', body: { type: 'payment.succeeded' } });
      showNotice('Mock payment complete — your order is confirmed.');
      navigate(`/orders/${payment.order.id}`);
    } catch (reason) { showNotice(errorText(reason), 'error'); }
    finally { setBusy(false); }
  };
  if (loading) return <section className="page-section"><div className="section-heading"><div><div className="eyebrow">YOUR BAG</div><h1>Shopping bag</h1></div></div><div className="cart-skeleton" /></section>;
  if (error) return <section className="page-section"><ErrorState text={error} retry={refresh} /></section>;
  if (payment) return <section className="checkout-success"><div className="success-icon"><Check size={30} /></div><div className="eyebrow">ALMOST YOURS</div><h1>Your order is reserved.</h1><p>Order <strong>#{payment.order.id.slice(0, 8).toUpperCase()}</strong> is waiting for its mock payment.</p><div className="checkout-total"><span>Order total</span><strong>{money(payment.order.total_amount)}</strong></div><button className="button button-primary" disabled={busy} onClick={pay}>{busy ? <Spinner /> : <CreditCard size={18} />} Pay now (simulation) <ArrowRight size={17} /></button><button className="text-button" onClick={() => navigate('/orders')}>Review my orders</button></section>;
  if (!items.length) return <section className="page-section"><div className="breadcrumbs"><button onClick={() => navigate('/')}>Home</button><span>/</span><span>Your bag</span></div><EmptyState title="Your bag is ready for a good find" detail="Explore the marketplace and save a little something for later." action={<button className="button button-primary" onClick={() => navigate('/products')}>Explore the marketplace <ArrowRight size={16} /></button>} /></section>;
  return (
    <section className="page-section cart-page">
      <div className="breadcrumbs"><button onClick={() => navigate('/')}>Home</button><span>/</span><span>Your bag</span></div>
      <div className="section-heading"><div><div className="eyebrow">YOUR GOOD FINDS</div><h1>Shopping bag <span className="count-bubble">{items.length}</span></h1><p>Everything you picked, all in one place.</p></div></div>
      <div className="cart-layout"><div className="cart-items">{items.map((item) => <article className="cart-item" key={item.sku_id}><div className="cart-item-art"><Package size={27} /></div><div className="cart-item-details"><span className="product-category">{item.sku_code}</span><h3>{item.name}</h3><span className="product-seller">Independent storefront</span><div className="quantity-control"><button aria-label="Decrease quantity" onClick={() => changeQuantity(item.sku_id, item.quantity - 1)}><Minus size={14} /></button><span>{item.quantity}</span><button aria-label="Increase quantity" onClick={() => changeQuantity(item.sku_id, item.quantity + 1)}><Plus size={14} /></button></div></div><div className="cart-item-price"><strong>{money(fromCents(cents(item.price) * BigInt(item.quantity)))}</strong><button className="remove-button" onClick={() => changeQuantity(item.sku_id, 0)}><Trash2 size={15} /> Remove</button></div></article>)}</div>
        <aside className="order-summary"><div className="eyebrow">ORDER SUMMARY</div><h2>Almost yours.</h2><label className="coupon-label">Have a coupon?<div className="coupon-input"><input placeholder="Enter code" value={coupon} onChange={(event) => { setCoupon(event.target.value); setCouponValid(false); }} /><button onClick={applyCoupon}>Apply</button></div></label>{couponValid && <div className="coupon-valid"><Check size={14} /> Coupon ready at checkout</div>}<div className="summary-line"><span>Subtotal</span><span>{money(subtotal)}</span></div><div className="summary-line"><span>Delivery</span><span className="free-label">Calculated by seller</span></div><div className="summary-total"><span>Estimated total</span><strong>{money(subtotal)}</strong></div><p className="summary-note"><LockKeyhole size={14} /> No real payment is collected in this demo.</p><button className="button button-primary full-button" disabled={busy} onClick={checkout}>{busy ? <Spinner /> : <LockKeyhole size={17} />} Continue to checkout <ArrowRight size={16} /></button></aside>
      </div>
    </section>
  );
}

function OrdersPage({ orderId, showNotice, navigate }: { orderId?: string; showNotice: (text: string, kind?: Notice['kind']) => void; navigate: (path: string) => void }) {
  const [orders, setOrders] = useState<any[]>([]);
  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [returnItem, setReturnItem] = useState('');
  const [busy, setBusy] = useState(false);
  const fetchOrders = useCallback(() => {
    setLoading(true);
    const task = orderId ? api(`/orders/${orderId}`).then(setDetail) : api<{ orders: any[] }>('/orders').then((result) => setOrders(result.orders));
    task.catch((cause) => setError(errorText(cause))).finally(() => setLoading(false));
  }, [orderId]);
  useEffect(() => { fetchOrders(); }, [fetchOrders]);
  const requestReturn = async (itemId: string) => {
    setBusy(true);
    try {
      await api(`/orders/${orderId}/returns`, { method: 'POST', body: { orderItemId: itemId, reason } });
      setReason(''); setReturnItem(''); showNotice('Return request sent to support.');
    } catch (cause) { showNotice(errorText(cause), 'error'); }
    finally { setBusy(false); }
  };
  if (loading) return <section className="page-section"><div className="section-heading"><div><div className="eyebrow">YOUR PURCHASES</div><h1>My orders</h1></div></div><div className="cart-skeleton" /></section>;
  if (error) return <section className="page-section"><ErrorState text={error} retry={fetchOrders} /></section>;
  if (!orderId) return <section className="page-section"><div className="breadcrumbs"><button onClick={() => navigate('/')}>Home</button><span>/</span><span>My orders</span></div><div className="section-heading"><div><div className="eyebrow">THE GOOD THINGS, ON THEIR WAY</div><h1>My orders</h1><p>Every thoughtful find, all in one place.</p></div></div>{orders.length ? <div className="order-list">{orders.map((order) => <button className="order-card" key={order.id} onClick={() => navigate(`/orders/${order.id}`)}><span className="order-icon"><Package size={21} /></span><span className="order-main"><strong>Order #{order.id.slice(0, 8).toUpperCase()}</strong><small>{new Date(order.created_at).toLocaleDateString()} · {order.payment_status || 'payment pending'}</small></span><span className="order-total">{money(order.total_amount)}</span><StatusPill status={order.status} /><ArrowRight size={17} /></button>)}</div> : <EmptyState title="Your order story starts here" detail="When you find something you love, your orders will show up here." action={<button className="button button-primary" onClick={() => navigate('/products')}>Discover the marketplace <ArrowRight size={16} /></button>} />}</section>;
  if (!detail) return <ErrorState text="Order not found." />;
  const timeline = ['pending_payment', 'paid', 'processing', 'shipped', 'delivered'];
  const currentStep = timeline.indexOf(detail.order.status);
  return <section className="page-section order-detail-page"><div className="breadcrumbs"><button onClick={() => navigate('/orders')}>My orders</button><span>/</span><span>#{detail.order.id.slice(0, 8).toUpperCase()}</span></div><div className="order-detail-heading"><div><div className="eyebrow">ORDER CONFIRMATION</div><h1>Good things are in motion.</h1><p>Placed {new Date(detail.order.created_at).toLocaleDateString()}</p></div><StatusPill status={detail.order.status} /></div><div className="timeline">{timeline.map((step, index) => <div className={`timeline-step ${index <= currentStep ? 'done' : ''}`} key={step}><span>{index < currentStep ? <Check size={15} /> : index + 1}</span><small>{step.replace('_', ' ')}</small></div>)}</div><div className="order-detail-grid"><div className="order-lines"><h2>In this order</h2>{detail.items.map((item: any) => <article className="order-line" key={item.id}><div className="cart-item-art"><Package size={22} /></div><div><strong>{item.product_name}</strong><small>{item.sku_code} · Qty {item.quantity}</small><strong>{money(item.line_total)}</strong></div><button className="text-button" onClick={() => setReturnItem(item.id)}><RotateCcw size={15} /> Request return</button></article>)}{returnItem && <div className="return-form"><label>Tell support what happened<textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} minLength={5} maxLength={1000} placeholder="A short reason helps us route your request." /></label><div><button className="button button-primary" disabled={busy || reason.trim().length < 5} onClick={() => requestReturn(returnItem)}>{busy ? <Spinner /> : 'Send return request'}</button><button className="text-button" onClick={() => setReturnItem('')}>Cancel</button></div></div>}</div><aside className="order-summary"><div className="eyebrow">PAYMENT</div><h2>Order total</h2><div className="summary-total"><span>Total paid</span><strong>{money(detail.order.total_amount)}</strong></div>{detail.payments.map((payment: any) => <div className="payment-line" key={payment.id}><CreditCard size={15} /><StatusPill status={payment.status} /></div>)}</aside></div></section>;
}

function SellerWorkspace({ showNotice }: { showNotice: (text: string, kind?: Notice['kind']) => void }) {
  const [sellers, setSellers] = useState<any[]>([]);
  const [sellerId, setSellerId] = useState('');
  const [products, setProducts] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [settlements, setSettlements] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [productForm, setProductForm] = useState({ name: '', description: '', category: '', price: '', quantity: '5' });
  const [editingProductId, setEditingProductId] = useState('');
  const [editForm, setEditForm] = useState({ name: '', price: '' });
  const [busy, setBusy] = useState(false);
  const loadSellers = useCallback(() => {
    setLoading(true);
    api<{ sellers: any[] }>('/sellers').then((result) => {
      setSellers(result.sellers);
      setSellerId((current) => result.sellers.some((seller) => seller.id === current) ? current : result.sellers[0]?.id || '');
      setError('');
    }).catch((cause) => setError(errorText(cause))).finally(() => setLoading(false));
  }, []);
  useEffect(() => { loadSellers(); }, [loadSellers]);
  useEffect(() => {
    if (!sellerId) { setProducts([]); setOrders([]); setSettlements([]); setStats(null); return; }
    let active = true;
    Promise.all([
      api<{ products: any[] }>(`/sellers/${sellerId}/products`),
      api<{ orders: any[] }>(`/sellers/${sellerId}/orders`),
      api<{ settlements: any[] }>(`/settlements?sellerId=${sellerId}`),
      api<{ stats: any }>(`/sellers/${sellerId}/dashboard`),
    ]).then(([productResult, orderResult, settlementResult, dashboard]) => {
      if (!active) return;
      setProducts(productResult.products); setOrders(orderResult.orders); setSettlements(settlementResult.settlements); setStats(dashboard.stats);
    }).catch((cause) => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [sellerId]);
  const createStore = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true);
    try { await api('/sellers', { method: 'POST', body: { businessName } }); setBusinessName(''); showNotice('Store submitted for admin approval.'); loadSellers(); }
    catch (cause) { showNotice(errorText(cause), 'error'); }
    finally { setBusy(false); }
  };
  const createProduct = async (event: FormEvent) => {
    event.preventDefault();
    if (!sellerId) return;
    setBusy(true);
    try {
      await api(`/sellers/${sellerId}/products`, { method: 'POST', body: {
        ...productForm, skuCode: `MS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        quantity: Number(productForm.quantity),
      } });
      setProductForm({ name: '', description: '', category: '', price: '', quantity: '5' });
      showNotice('Your product is live in the catalog.'); refreshWorkspace();
    } catch (cause) { showNotice(errorText(cause), 'error'); }
    finally { setBusy(false); }
  };
  const refreshWorkspace = () => {
    if (!sellerId) return;
    Promise.all([
      api<{ products: any[] }>(`/sellers/${sellerId}/products`).then((result) => setProducts(result.products)),
      api<{ orders: any[] }>(`/sellers/${sellerId}/orders`).then((result) => setOrders(result.orders)),
      api<{ settlements: any[] }>(`/settlements?sellerId=${sellerId}`).then((result) => setSettlements(result.settlements)),
      api<{ stats: any }>(`/sellers/${sellerId}/dashboard`).then((result) => setStats(result.stats)),
    ]).catch((cause) => setError(errorText(cause)));
  };
  const adjustStock = async (product: any, delta: number) => {
    try {
      await api(`/sellers/${sellerId}/products/${product.id}`, { method: 'PATCH', body: { quantityDelta: delta } });
      showNotice('Inventory updated.'); refreshWorkspace();
    } catch (cause) { showNotice(errorText(cause), 'error'); }
  };
  const editProduct = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api(`/sellers/${sellerId}/products/${editingProductId}`, { method: 'PATCH', body: editForm });
      setEditingProductId('');
      showNotice('Product details updated.');
      refreshWorkspace();
    } catch (cause) { showNotice(errorText(cause), 'error'); }
  };
  const archiveProduct = async (productId: string) => {
    try { await api(`/sellers/${sellerId}/products/${productId}`, { method: 'DELETE' }); showNotice('Product archived.'); refreshWorkspace(); }
    catch (cause) { showNotice(errorText(cause), 'error'); }
  };
  if (loading) return <WorkspaceLoading title="Seller studio" />;
  if (error) return <WorkspacePage title="Seller studio" subtitle="Your independent shop, all in one place." error={error} retry={loadSellers} />;
  if (!sellers.length) return <section className="workspace-page"><WorkspaceHeading eyebrow="SELLER STUDIO" title="Start your storefront." subtitle="Set up your seller profile. An admin will review it before your shop goes live." /><form className="inline-create-form" onSubmit={createStore}><label>Store name<input value={businessName} onChange={(event) => setBusinessName(event.target.value)} minLength={1} maxLength={160} required placeholder="The name customers will see" /></label><button className="button button-primary" disabled={busy}>{busy ? <Spinner /> : <Plus size={17} />} Create storefront</button></form></section>;
  const selectedSeller = sellers.find((seller) => seller.id === sellerId);
  return <section className="workspace-page"><WorkspaceHeading eyebrow="SELLER STUDIO" title="Your shop, in good company." subtitle="Products, fulfillment, and store performance." action={<label className="select-wrap seller-select"><Store size={16} /><select value={sellerId} onChange={(event) => setSellerId(event.target.value)}>{sellers.map((seller) => <option key={seller.id} value={seller.id}>{seller.business_name} · {seller.status}</option>)}</select><ChevronDown size={16} /></label>} />
    {selectedSeller?.status !== 'active' && <div className="notice-banner"><Clock3 size={17} /> Your storefront is <strong>{selectedSeller?.status}</strong>. It will appear in the catalog once approved.</div>}
    <div className="stat-grid"><StatCard label="Products" value={stats?.product_count} icon={<Package size={19} />} /><StatCard label="Available units" value={stats?.available_units} icon={<Boxes size={19} />} /><StatCard label="Orders" value={stats?.order_count} icon={<ReceiptText size={19} />} /><StatCard label="Gross sales" value={stats ? money(stats.gross_sales) : '—'} icon={<BarChart3 size={19} />} /></div>
    <div className="seller-workspace-grid"><div className="workspace-panel"><div className="panel-heading"><div><h2>Your products</h2><p>Manage your live catalog and stock.</p></div><span className="count-bubble">{products.length}</span></div>
      {products.length ? <div className="seller-product-list">{products.map((product) => <div key={product.id} className="seller-product-item">
        <div className="seller-product-row"><div className="mini-product-art"><Package size={19} /></div><div className="seller-product-name"><strong>{product.name}</strong><small>{product.sku_code} · {money(product.price)}</small></div><div className="stock-adjust"><button onClick={() => adjustStock(product, -1)} aria-label="Remove one stock unit"><Minus size={14} /></button><span>{product.available_quantity}</span><button onClick={() => adjustStock(product, 1)} aria-label="Add one stock unit"><Plus size={14} /></button></div><button className="icon-button subtle-edit" onClick={() => { setEditingProductId(product.id); setEditForm({ name: product.name, price: product.price }); }} title="Edit product"><Edit3 size={15} /></button><button className="icon-button subtle-danger" onClick={() => archiveProduct(product.id)} title="Archive product"><Trash2 size={16} /></button></div>
        {editingProductId === product.id && <form className="inline-edit-form" onSubmit={editProduct}><label>Product name<input value={editForm.name} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} required maxLength={200} /></label><label>Price (INR)<input type="number" step="0.01" min="0.01" value={editForm.price} onChange={(event) => setEditForm({ ...editForm, price: event.target.value })} required /></label><button className="button button-soft"><Check size={14} /> Save</button><button type="button" className="text-button" onClick={() => setEditingProductId('')}>Cancel</button></form>}
      </div>)}</div> : <EmptyState title="Your catalog is waiting" detail="Add a product to get your storefront started." />}
      <details className="product-create"><summary><Plus size={17} /> Add a product</summary><form onSubmit={createProduct} className="create-product-form"><label>Product name<input value={productForm.name} onChange={(event) => setProductForm({ ...productForm, name: event.target.value })} minLength={1} maxLength={200} required /></label><div className="form-row"><label>Category<input value={productForm.category} onChange={(event) => setProductForm({ ...productForm, category: event.target.value })} maxLength={80} required placeholder="e.g. home" /></label><label>Price (INR)<input type="number" step="0.01" min="0.01" value={productForm.price} onChange={(event) => setProductForm({ ...productForm, price: event.target.value })} required /></label></div><div className="form-row"><label>Starting stock<input type="number" min="0" max="100000" value={productForm.quantity} onChange={(event) => setProductForm({ ...productForm, quantity: event.target.value })} required /></label><label>Description<input value={productForm.description} onChange={(event) => setProductForm({ ...productForm, description: event.target.value })} maxLength={5000} /></label></div><button className="button button-primary" disabled={busy}>{busy ? <Spinner /> : 'Add to catalog'}</button></form></details>
    </div><div className="workspace-side"><div className="workspace-panel"><div className="panel-heading"><div><h2>Recent orders</h2><p>Your sales activity.</p></div><ReceiptText size={18} /></div>{orders.length ? orders.slice(0, 8).map((order) => <div className="compact-row" key={order.id}><div><strong>#{order.id.slice(0, 8).toUpperCase()}</strong><small>{new Date(order.created_at).toLocaleDateString()}</small></div><StatusPill status={order.status} /></div>) : <EmptyState title="No orders yet" detail="Orders from your storefront will appear here." />}</div>
      <div className="workspace-panel"><div className="panel-heading"><div><h2>Settlements</h2><p>Your share from completed orders.</p></div><CreditCard size={18} /></div>{settlements.length ? settlements.slice(0, 8).map((settlement) => <div className="compact-row" key={settlement.id}><div><strong>{money(settlement.amount)}</strong><small>{new Date(settlement.created_at).toLocaleDateString()}</small></div><StatusPill status={settlement.status} /></div>) : <EmptyState title="No settlements yet" detail="Payout details show after an order is paid." />}</div></div></div>
  </section>;
}

function WarehouseWorkspace({ showNotice }: { showNotice: (text: string, kind?: Notice['kind']) => void }) {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(() => {
    setLoading(true);
    api<{ items: any[] }>('/warehouse/orders').then((result) => { setItems(result.items); setError(''); }).catch((cause) => setError(errorText(cause))).finally(() => setLoading(false));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const advance = async (item: any) => {
    const next = item.order_status === 'paid' ? 'processing' : item.order_status === 'processing' ? 'shipped' : 'delivered';
    try { await api(`/warehouse/orders/${item.order_id}/status`, { method: 'PATCH', body: { status: next } }); showNotice(`Order moved to ${next}.`); refresh(); }
    catch (cause) { showNotice(errorText(cause), 'error'); }
  };
  if (loading) return <WorkspaceLoading title="Fulfillment desk" />;
  return <section className="workspace-page"><WorkspaceHeading eyebrow="WAREHOUSE" title="Ready for the next stop." subtitle="Orders that need care from packing through delivery." action={<button className="button button-outline" onClick={refresh}><RefreshCw size={16} /> Refresh queue</button>} />{error && <ErrorState text={error} retry={refresh} />}{items.length ? <div className="fulfillment-list">{items.map((item) => <article className="fulfillment-card" key={item.order_item_id}><div className="fulfillment-icon"><Package size={21} /></div><div className="fulfillment-main"><div className="order-reference">ORDER #{item.order_id.slice(0, 8).toUpperCase()}</div><h3>{item.product_name}</h3><p>{item.sku_code} · Quantity {item.quantity}</p></div><StatusPill status={item.order_status} /><button className="button button-primary" onClick={() => advance(item)}>{item.order_status === 'paid' ? <><Boxes size={16} /> Start packing</> : item.order_status === 'processing' ? <><Truck size={16} /> Mark shipped</> : <><Check size={16} /> Mark delivered</>}</button></article>)}</div> : <EmptyState title="The fulfillment queue is clear" detail="Paid marketplace orders will show here when they need packing or shipping." />}</section>;
}

function SupportWorkspace({ showNotice }: { showNotice: (text: string, kind?: Notice['kind']) => void }) {
  const [returns, setReturns] = useState<any[]>([]);
  const [disputes, setDisputes] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(() => {
    setLoading(true);
    Promise.all([api<{ returns: any[] }>('/returns'), api<{ disputes: any[] }>('/disputes')])
      .then(([returnData, disputeData]) => { setReturns(returnData.returns); setDisputes(disputeData.disputes); setError(''); })
      .catch((cause) => setError(errorText(cause))).finally(() => setLoading(false));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const update = async (path: string, status: string) => {
    try { await api(path, { method: 'PATCH', body: { status } }); showNotice(`Request updated to ${status}.`); refresh(); }
    catch (cause) { showNotice(errorText(cause), 'error'); }
  };
  if (loading) return <WorkspaceLoading title="Support desk" />;
  return <section className="workspace-page"><WorkspaceHeading eyebrow="SUPPORT" title="Here for the human moments." subtitle="Returns and order disputes, handled with care." action={<button className="button button-outline" onClick={refresh}><RefreshCw size={16} /> Refresh</button>} />{error && <ErrorState text={error} retry={refresh} />}
    <div className="support-grid"><div className="workspace-panel"><div className="panel-heading"><div><h2>Return requests</h2><p>Customer requests for a little help.</p></div><span className="count-bubble">{returns.length}</span></div>{returns.length ? returns.map((item) => <article className="case-card" key={item.id}><div className="case-head"><div className="case-icon"><RotateCcw size={17} /></div><div><strong>Return · order #{item.order_id.slice(0, 8).toUpperCase()}</strong><small>{new Date(item.created_at).toLocaleDateString()}</small></div><StatusPill status={item.status} /></div><p>{item.reason}</p><div className="case-actions"><button className="button button-soft" onClick={() => update(`/returns/${item.id}/status`, 'approved')}>Approve</button><button className="button button-outline" onClick={() => update(`/returns/${item.id}/status`, 'rejected')}>Decline</button></div></article>) : <EmptyState title="No return requests" detail="New customer requests will be listed here." />}</div>
      <div className="workspace-panel"><div className="panel-heading"><div><h2>Order disputes</h2><p>Investigations opened by customers.</p></div><span className="count-bubble">{disputes.length}</span></div>{disputes.length ? disputes.map((item) => <article className="case-card" key={item.id}><div className="case-head"><div className="case-icon dispute"><AlertCircle size={17} /></div><div><strong>Dispute · order #{item.order_id.slice(0, 8).toUpperCase()}</strong><small>{new Date(item.created_at).toLocaleDateString()}</small></div><StatusPill status={item.status} /></div><p>{item.reason}</p><div className="case-actions"><button className="button button-soft" onClick={() => update(`/disputes/${item.id}/status`, 'investigating')}>Investigate</button><button className="button button-outline" onClick={() => update(`/disputes/${item.id}/status`, 'resolved')}>Resolve</button><button className="button button-outline" onClick={() => update(`/disputes/${item.id}/status`, 'rejected')}>Reject</button></div></article>) : <EmptyState title="No open disputes" detail="Order disputes needing attention will appear here." />}</div></div>
  </section>;
}

function AdminWorkspace({ showNotice }: { showNotice: (text: string, kind?: Notice['kind']) => void }) {
  const [dashboard, setDashboard] = useState<any>(null);
  const [sellers, setSellers] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [settlements, setSettlements] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(() => {
    setLoading(true);
    Promise.all([
      api('/admin/dashboard'), api<{ sellers: any[] }>('/admin/sellers'),
      api<{ users: any[] }>('/admin/users'), api<{ settlements: any[] }>('/settlements'),
    ]).then(([summary, sellerData, userData, settlementData]) => {
      setDashboard(summary); setSellers(sellerData.sellers); setUsers(userData.users); setSettlements(settlementData.settlements); setError('');
    }).catch((cause) => setError(errorText(cause))).finally(() => setLoading(false));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const updateSeller = async (seller: any, change: Record<string, unknown>) => {
    try { await api(`/admin/sellers/${seller.id}`, { method: 'PATCH', body: change }); showNotice('Seller settings saved.'); refresh(); }
    catch (cause) { showNotice(errorText(cause), 'error'); }
  };
  if (loading) return <WorkspaceLoading title="Marketplace overview" />;
  const revenue = dashboard?.revenue || [];
  const maxRevenue = Math.max(1, ...revenue.map((item: any) => Number(item.revenue)));
  return <section className="workspace-page"><WorkspaceHeading eyebrow="ADMINISTRATION" title="The marketplace, in view." subtitle="A real-time look at the people, shops, and sales that make it work." action={<button className="button button-outline" onClick={refresh}><RefreshCw size={16} /> Refresh data</button>} />{error && <ErrorState text={error} retry={refresh} />}
    <div className="stat-grid admin-stats"><StatCard label="Gross revenue" value={money(dashboard?.stats?.gross_revenue || '0')} icon={<BarChart3 size={19} />} /><StatCard label="Marketplace orders" value={dashboard?.stats?.order_count ?? '—'} icon={<ReceiptText size={19} />} /><StatCard label="Independent sellers" value={dashboard?.stats?.seller_count ?? '—'} icon={<Store size={19} />} /><StatCard label="Registered users" value={dashboard?.stats?.user_count ?? '—'} icon={<Users size={19} />} /></div>
    <div className="admin-grid"><section className="workspace-panel revenue-panel"><div className="panel-heading"><div><h2>Revenue over time</h2><p>Paid marketplace order value, by month.</p></div><div className="chart-period"><BarChart3 size={16} /> Last 6 months</div></div>{revenue.length ? <div className="revenue-chart" role="img" aria-label="Monthly marketplace revenue"><div className="chart-y-label">{money(maxRevenue)}</div><div className="chart-bars">{revenue.map((item: any) => <div className="chart-column" key={item.month}><div className="chart-value">{money(item.revenue)}</div><div className="chart-bar-track"><div className="chart-bar" style={{ height: `${Math.max(4, Number(item.revenue) / maxRevenue * 100)}%` }} /></div><span>{item.month}</span></div>)}</div></div> : <EmptyState title="No revenue to chart yet" detail="Revenue appears after the first marketplace payment." />}</section>
      <section className="workspace-panel"><div className="panel-heading"><div><h2>Seller approvals</h2><p>Review storefronts joining the marketplace.</p></div><span className="count-bubble">{sellers.filter((seller) => seller.status === 'pending').length}</span></div>{sellers.length ? <div className="admin-seller-list">{sellers.map((seller) => <article className="admin-seller-row" key={seller.id}><div className="seller-avatar"><Store size={17} /></div><div className="admin-seller-details"><strong>{seller.business_name}</strong><small>{seller.full_name} · {seller.email}</small><StatusPill status={seller.status} /></div><div className="seller-admin-actions">{seller.status === 'pending' ? <button className="button button-soft" onClick={() => updateSeller(seller, { status: 'active' })}><BadgeCheck size={15} /> Approve</button> : <button className="button button-outline" onClick={() => updateSeller(seller, { status: 'suspended' })}>Suspend</button>}</div></article>)}</div> : <EmptyState title="No storefronts yet" detail="Seller applications will arrive here." />}</section>
    </div>
    <div className="admin-grid admin-bottom"><section className="workspace-panel"><div className="panel-heading"><div><h2>Commission rates</h2><p>Set the seller's marketplace share.</p></div></div>{sellers.map((seller) => <div className="commission-row" key={seller.id}><div><strong>{seller.business_name}</strong><small>{seller.status}</small></div><label><input type="number" min="0" max="99.99" step="0.01" defaultValue={seller.commission_rate} aria-label={`Commission for ${seller.business_name}`} /><span>%</span></label><button className="button button-soft" onClick={(event) => { const input = event.currentTarget.parentElement?.querySelector('input'); if (input) updateSeller(seller, { commissionRate: Number(input.value) }); }}>Save</button></div>)}</section>
      <section className="workspace-panel"><div className="panel-heading"><div><h2>Settlements</h2><p>Seller shares from paid orders.</p></div><CreditCard size={18} /></div>{settlements.length ? settlements.slice(0, 7).map((settlement) => <div className="compact-row" key={settlement.id}><div><strong>{money(settlement.amount)}</strong><small>Seller {settlement.seller_id.slice(0, 7)} · {new Date(settlement.created_at).toLocaleDateString()}</small></div><StatusPill status={settlement.status} /></div>) : <EmptyState title="No settlements yet" detail="Seller settlements appear after paid orders." />}</section>
    </div>
    <section className="workspace-panel users-panel"><div className="panel-heading"><div><h2>People in the marketplace</h2><p>Account roles and signup activity.</p></div><span className="count-bubble">{users.length}</span></div>{users.length ? <div className="table-scroll"><table><thead><tr><th>Person</th><th>Email</th><th>Role</th><th>Joined</th></tr></thead><tbody>{users.map((person) => <tr key={person.id}><td>{person.full_name}</td><td>{person.email}</td><td><span className="role-tag">{ROLE_LABEL[person.role] || person.role}</span></td><td>{new Date(person.created_at).toLocaleDateString()}</td></tr>)}</tbody></table></div> : <EmptyState title="No users yet" detail="New marketplace accounts will appear here." />}</section>
  </section>;
}

function WorkspaceHeading({ eyebrow, title, subtitle, action }: { eyebrow: string; title: string; subtitle: string; action?: React.ReactNode }) {
  return <div className="workspace-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>;
}
function WorkspaceLoading({ title }: { title: string }) {
  return <section className="workspace-page"><div className="workspace-heading"><div><div className="eyebrow">MARKETSPHERE</div><h1>{title}</h1></div><Spinner /></div><div className="stat-grid">{[1, 2, 3, 4].map((value) => <div className="stat-skeleton" key={value} />)}</div><div className="cart-skeleton" /></section>;
}
function WorkspacePage({ title, subtitle, error, retry }: { title: string; subtitle: string; error: string; retry: () => void }) {
  return <section className="workspace-page"><WorkspaceHeading eyebrow="MARKETSPHERE" title={title} subtitle={subtitle} /><ErrorState text={error} retry={retry} /></section>;
}
function StatCard({ label, value, icon }: { label: string; value: React.ReactNode; icon: React.ReactNode }) {
  return <div className="stat-card"><span className="stat-icon">{icon}</span><span className="stat-label">{label}</span><strong>{value ?? '—'}</strong></div>;
}
function NoAccess() {
  return <EmptyState title="This workspace is for another role" detail="Sign in with an account that has access to this area." action={<button className="button button-outline" onClick={() => { setToken(null); window.location.assign('/login'); }}>Switch account</button>} />;
}

