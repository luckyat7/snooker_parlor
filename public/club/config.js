'use strict';
const params = new URLSearchParams(location.search);
const parlorId = (params.get('parlor') || 'dwarka-billiards').toLowerCase();
const qrPage = location.pathname.endsWith('/qr.html') || params.has('table');
const initialTable = (params.get('table') || '').trim();
