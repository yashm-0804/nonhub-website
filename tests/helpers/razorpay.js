// A programmable in-memory Razorpay for tests (orders + payments). Nothing here touches the network.
// Plug it into the gas.js fake:  g.state.fetchHandler = rzp.handler;
"use strict";

function makeRazorpay() {
  const rz = {
    orders: new Map(),      // id -> { id, amount, currency, receipt, notes, status, created_at }
    payments: [],           // { id, order_id, amount, status }
    creates: 0,
    gets: [],               // every GET path seen, in order
    failGet: new Set(),     // order IDs whose GETs answer HTTP 500
    throwOn: new Set(),     // order IDs whose GETs throw (network error)
    onGet: null,            // optional hook(path) called before a GET is answered
    handler(url, o) {
      const path = url.replace("https://api.razorpay.com", "");
      if (o.method === "post" && path === "/v1/orders") {
        const p = JSON.parse(o.payload);
        rz.creates++;
        const id = "order_FAKE" + String(rz.creates).padStart(6, "0");
        const order = { id, amount: p.amount, currency: p.currency, receipt: p.receipt, notes: p.notes, status: "created", created_at: 1 };
        rz.orders.set(id, order);
        return { code: 200, body: order };
      }
      if (o.method === "get") {
        rz.gets.push(path);
        if (rz.onGet) rz.onGet(path);
        const m = /^\/v1\/orders\/(order_[A-Za-z0-9]+)(\/payments)?$/.exec(path);
        if (!m) return { code: 404, body: {} };
        const id = decodeURIComponent(m[1]);
        if (rz.throwOn.has(id)) throw new Error("network down");
        if (rz.failGet.has(id)) return { code: 500, body: {} };
        const order = rz.orders.get(id);
        if (!order) return { code: 404, body: {} };
        if (m[2]) return { code: 200, body: { items: rz.payments.filter((p) => p.order_id === id) } };
        return { code: 200, body: order };
      }
      return { code: 404, body: {} };
    },
    // The customer paid: the order becomes "paid" and a captured payment exists.
    capture(orderId, payId, amount) {
      const order = rz.orders.get(orderId);
      order.status = "paid";
      rz.payments.push({ id: payId, order_id: orderId, amount: amount == null ? order.amount : amount, status: "captured" });
    },
    attempt(orderId) { rz.orders.get(orderId).status = "attempted"; }
  };
  return rz;
}

module.exports = { makeRazorpay };
