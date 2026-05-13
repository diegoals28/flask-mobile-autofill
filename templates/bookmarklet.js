(function() {
    var BASE = '{{ base_url }}'.replace('http://', 'https://');

    // Remove previous overlay if any
    var old = document.getElementById('__af_overlay');
    if (old) old.remove();

    // Overlay
    var overlay = document.createElement('div');
    overlay.id = '__af_overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.6);z-index:99998;display:flex;align-items:center;justify-content:center;font-family:-apple-system,sans-serif;';

    var box = document.createElement('div');
    box.style.cssText = 'background:#1e293b;border-radius:16px;padding:20px;max-width:340px;width:90%;max-height:80vh;overflow-y:auto;color:#e2e8f0;';

    box.innerHTML = '<div style="text-align:center;font-size:1.1rem;font-weight:700;margin-bottom:14px;color:white;">Autofill</div>' +
        '<div id="__af_list" style="text-align:center;color:#94a3b8;padding:20px 0;">Cargando...</div>' +
        '<button id="__af_close" style="display:block;width:100%;margin-top:12px;padding:10px;border:none;border-radius:10px;background:#475569;color:#94a3b8;font-size:0.9rem;font-weight:600;cursor:pointer;">Cerrar</button>';

    overlay.appendChild(box);
    document.body.appendChild(overlay);

    box.querySelector('#__af_close').onclick = function() { overlay.remove(); };
    overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

    var listEl = document.getElementById('__af_list');

    // --- Utilities ---

    function setNativeValue(el, value) {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // --- Category detection from DOM headings ---

    function clasificarTexto(texto) {
        var t = texto.toLowerCase();

        // Guide check FIRST
        if (/\bguide\b|\bguides\b|\bguía|guías|guida|tesserino|group.?leader|\bpass\b/i.test(t)) return 'guia';

        var dashIdx = t.lastIndexOf(' - ');
        var desc = dashIdx >= 0 ? t.substring(dashIdx + 3) : t;

        if (/intero|adulto|adult|full.?price/.test(desc)) return 'adulto';
        if (/ridotto|reduced|riduz/.test(desc)) return 'ridotto';
        if (/gratuit|free|gratis|under.?18/.test(desc)) return 'gratuito';

        if (/intero|adulto|adult|full.?price/.test(t)) return 'adulto';
        if (/ridotto|reduced|riduz/.test(t)) return 'ridotto';
        if (/gratuit|free|gratis|under.?18/.test(t)) return 'gratuito';

        return null;
    }

    function encontrarCategoria(inputEl) {
        var jeReady = inputEl.closest('.je-ready');
        if (jeReady) {
            var heading = jeReady.querySelector('h2, h3');
            if (heading) {
                var cat = clasificarTexto(heading.textContent);
                if (cat) return cat;
            }
            var fullTxt = jeReady.textContent || '';
            if (/\bguide\b|\bguides\b|\bguía|guías|guida|tesserino|group.?leader|\bpass\b/i.test(fullTxt)) {
                return 'guia';
            }
        }
        var container = inputEl.parentElement;
        while (container && container !== document.body) {
            for (var j = 0; j < container.children.length; j++) {
                var child = container.children[j];
                if (child.querySelector && child.querySelector('input[name^="partecipantsData"]')) continue;
                if (child === inputEl) continue;
                var texto = (child.textContent || '').trim();
                if (!texto || texto.length > 150) continue;
                var cat = clasificarTexto(texto);
                if (cat) return cat;
            }
            container = container.parentElement;
        }
        return 'adulto';
    }

    function mapearSlots() {
        var slots = [];
        var i = 0;
        while (true) {
            var input = document.querySelector("input[name='partecipantsData[" + i + "][firstName]']");
            if (!input) break;
            slots.push({ index: i, categoria: encontrarCategoria(input) });
            i++;
        }
        return slots;
    }

    // --- Smart category-based assignment ---

    function asignarPorCategoria(participants) {
        var slots = mapearSlots();
        if (slots.length === 0) return 0;

        var hayCategoria = participants.some(function(p) { return p.categoria; });
        if (!hayCategoria) return rellenarSecuencial(participants);

        var porCat = { guia: [], gratuito: [], adulto: [], ridotto: [] };
        participants.forEach(function(p) {
            var cat = p.categoria || 'adulto';
            if (porCat[cat]) porCat[cat].push(p);
            else porCat.adulto.push(p);
        });

        var slotsPor = { guia: [], gratuito: [], adulto: [], ridotto: [] };
        slots.forEach(function(s) {
            if (slotsPor[s.categoria]) slotsPor[s.categoria].push(s);
            else slotsPor.adulto.push(s);
        });

        // Guide slots only need badge number, not participant names — exclude
        if (porCat.guia.length > 0) porCat.guia = [];
        if (slotsPor.guia.length > 0) slotsPor.guia = [];

        var asignaciones = {};
        var sinSlot = [];

        ['guia', 'gratuito', 'adulto', 'ridotto'].forEach(function(cat) {
            var personas = porCat[cat];
            var slotsDisp = slotsPor[cat];
            personas.forEach(function(p, i) {
                if (i < slotsDisp.length) asignaciones[slotsDisp[i].index] = p;
                else sinSlot.push(p);
            });
        });

        if (sinSlot.length) {
            var todosSlots = slotsPor.gratuito.concat(slotsPor.adulto, slotsPor.ridotto);
            var idx = 0;
            todosSlots.forEach(function(s) {
                if (idx >= sinSlot.length) return;
                if (!(s.index in asignaciones)) asignaciones[s.index] = sinSlot[idx++];
            });
        }

        var filled = 0;
        for (var slotIdx in asignaciones) {
            var p = asignaciones[slotIdx];
            var nombre = document.querySelector("input[name='partecipantsData[" + slotIdx + "][firstName]']");
            var apellido = document.querySelector("input[name='partecipantsData[" + slotIdx + "][lastName]']");
            if (nombre) { setNativeValue(nombre, p.nombre || ''); filled++; }
            if (apellido) { setNativeValue(apellido, p.apellido || ''); filled++; }
        }
        return filled;
    }

    function rellenarSecuencial(participants) {
        var filled = 0;
        participants.forEach(function(p, i) {
            var nombre = document.querySelector("input[name='partecipantsData[" + i + "][firstName]']");
            var apellido = document.querySelector("input[name='partecipantsData[" + i + "][lastName]']");
            if (nombre) { setNativeValue(nombre, p.nombre || ''); filled++; }
            if (apellido) { setNativeValue(apellido, p.apellido || ''); filled++; }
        });
        return filled;
    }

    // --- Fill with observer ---

    function validarParticipantes(participants) {
        var avisos = [];
        var seen = {}, dupes = [];
        participants.forEach(function(p) {
            var n = (p.nombre || '').trim().toLowerCase();
            var a = (p.apellido || '').trim().toLowerCase();
            if (!n && !a) return;
            var key = n + '|' + a;
            seen[key] = (seen[key] || 0) + 1;
        });
        for (var key in seen) {
            if (seen[key] > 1) {
                var parts = key.split('|');
                dupes.push(parts[0] + ' ' + parts[1] + ' (x' + seen[key] + ')');
            }
        }
        if (dupes.length) avisos.push('Duplicados: ' + dupes.join(', '));
        var sospechosos = /^(da cercare|to find|tbd|tbc|test|xxx|nome|cognome|name|surname|n\/a|na|\.+|-+|\?+)$/i;
        var malos = [];
        participants.forEach(function(p) {
            var n = (p.nombre || '').trim();
            var a = (p.apellido || '').trim();
            var full = (n + ' ' + a).trim();
            if (sospechosos.test(n) || sospechosos.test(a) || sospechosos.test(full)) malos.push(full || '(vacio)');
            else if (n.length === 1 || a.length === 1) malos.push(full);
            else if (/\d/.test(n) || /\d/.test(a)) malos.push(full);
            else if (!n || !a) malos.push(full || '(vacio)');
        });
        if (malos.length) avisos.push('Nombres sospechosos: ' + malos.join(', '));
        return avisos;
    }

    function doFill(participants) {
        var avisos = validarParticipantes(participants);
        var avisoHtml = avisos.length ? avisos.map(function(a) { return '<div style="color:#fbbf24;font-size:0.8rem;margin-bottom:4px;">&#9888; ' + a + '</div>'; }).join('') : '';
        listEl.innerHTML = '<div style="padding:20px 0;">&#9203; Rellenando...</div>';
        var filled = asignarPorCategoria(participants);

        if (filled > 0) {
            listEl.innerHTML = avisoHtml + '<div style="color:#86efac;font-size:1.1rem;font-weight:700;">&#10004; ' + participants.length + ' participantes rellenados</div>';
            setTimeout(function() { overlay.remove(); }, avisos.length ? 4000 : 1500);
            return;
        }

        listEl.textContent = 'Esperando campos...';
        var obs = new MutationObserver(function() {
            var f = asignarPorCategoria(participants);
            if (f > 0) {
                obs.disconnect();
                listEl.innerHTML = avisoHtml + '<div style="color:#86efac;font-size:1.1rem;font-weight:700;">&#10004; ' + participants.length + ' participantes rellenados</div>';
                setTimeout(function() { overlay.remove(); }, avisos.length ? 4000 : 1500);
            }
        });
        obs.observe(document.documentElement, { childList: true, subtree: true });
        setTimeout(function() {
            obs.disconnect();
            listEl.innerHTML = '<div style="color:#fca5a5;">No se encontraron campos.<br>Asegurate de estar en la pagina correcta.</div>';
        }, 15000);
    }

    // --- Build UI: Tour mode (date/time already selected in /mobile) ---

    function showTourMode(tours) {
        var html = '<div style="text-align:left;margin-bottom:12px;">';

        Object.keys(tours).forEach(function(id) {
            var t = tours[id];
            var btn = document.createElement('button');
            btn.style.cssText = 'display:block;width:100%;padding:12px;margin-bottom:6px;border:none;border-radius:10px;background:#334155;color:#e2e8f0;font-size:0.95rem;font-weight:600;cursor:pointer;text-align:left;';
            btn.innerHTML = t.icon + ' ' + t.name + ' <span style="opacity:0.6;font-size:0.8rem;">' + t.lang + '</span>';
            btn.onclick = function() { showDatePicker(id, t); };
            listEl.appendChild(btn);
        });
    }

    function showDatePicker(tourId, tour) {
        listEl.innerHTML = '<div style="font-weight:600;margin-bottom:10px;">' + tour.icon + ' ' + tour.name + ' ' + tour.lang + '</div>' +
            '<input type="date" id="__af_date" style="width:100%;padding:10px;border:1px solid #475569;border-radius:8px;background:#334155;color:#e2e8f0;font-size:1rem;" value="' + new Date().toISOString().slice(0, 10) + '">' +
            '<button id="__af_dateBtn" style="display:block;width:100%;margin-top:8px;padding:10px;border:none;border-radius:10px;background:#2563eb;color:white;font-weight:600;cursor:pointer;">Ver horarios</button>';
        document.getElementById('__af_dateBtn').onclick = function() { loadTourSlots(tourId, tour); };
    }

    function loadTourSlots(tourId, tour) {
        var dateVal = document.getElementById('__af_date').value;
        if (!dateVal) return;
        listEl.innerHTML = '<div style="padding:20px 0;">Cargando horarios...</div>';

        fetch(BASE + '/api/tour/' + tourId + '/slots?date=' + dateVal)
            .then(function(r) { return r.json(); })
            .then(function(slots) {
                if (!slots.length) {
                    listEl.innerHTML = '<div style="color:#94a3b8;">No hay horarios para esta fecha</div>';
                    return;
                }
                listEl.innerHTML = '<div style="font-weight:600;margin-bottom:10px;">' + tour.icon + ' ' + tour.name + ' — ' + dateVal + '</div>';
                slots.forEach(function(s) {
                    var btn = document.createElement('button');
                    btn.style.cssText = 'display:flex;justify-content:space-between;align-items:center;width:100%;padding:12px 16px;margin-bottom:6px;border:none;border-radius:10px;background:#334155;color:#e2e8f0;font-size:0.95rem;font-weight:600;cursor:pointer;';
                    btn.innerHTML = '<span>' + s.start_time + '</span><span style="opacity:0.7;font-size:0.85rem;">' + s.count + ' pers.</span>';
                    btn.onclick = function() { loadTourParticipants(tourId, dateVal, s.start_time); };
                    listEl.appendChild(btn);
                });
            })
            .catch(function(err) {
                listEl.innerHTML = '<div style="color:#fca5a5;">Error: ' + err.message + '</div>';
            });
    }

    function loadTourParticipants(tourId, date, time) {
        listEl.innerHTML = '<div style="padding:20px 0;">&#9203; Cargando participantes...</div>';

        fetch(BASE + '/api/tour/' + tourId + '/participants?date=' + date + '&time=' + time)
            .then(function(r) { return r.json(); })
            .then(function(participants) {
                if (!participants.length) {
                    listEl.innerHTML = '<div style="color:#fca5a5;">No hay participantes</div>';
                    return;
                }
                doFill(participants);
            })
            .catch(function(err) {
                listEl.innerHTML = '<div style="color:#fca5a5;">Error: ' + err.message + '</div>';
            });
    }

    // --- Build UI: CSV group mode ---

    function showGroupSelector(groups) {
        groups.forEach(function(g) {
            var btn = document.createElement('button');
            btn.style.cssText = 'display:flex;justify-content:space-between;align-items:center;width:100%;padding:12px 16px;margin-bottom:8px;border:none;border-radius:10px;background:#334155;color:#e2e8f0;font-size:0.95rem;font-weight:600;cursor:pointer;';
            btn.innerHTML = '<span>' + g.tag + '</span><span style="background:rgba(255,255,255,0.15);padding:2px 10px;border-radius:20px;font-size:0.8rem;">' + g.num_participants + '</span>';
            btn.onclick = function() { loadGroupParticipants(g.id); };
            listEl.appendChild(btn);
        });
    }

    function loadGroupParticipants(groupId) {
        listEl.innerHTML = '<div style="padding:20px 0;">&#9203; Cargando...</div>';
        fetch(BASE + '/api/group/' + groupId)
            .then(function(r) { return r.json(); })
            .then(function(participants) {
                if (!participants.length) {
                    listEl.innerHTML = '<div style="color:#fca5a5;">Grupo vacio</div>';
                    return;
                }
                doFill(participants);
            })
            .catch(function(err) {
                listEl.innerHTML = '<div style="color:#fca5a5;">Error: ' + err.message + '</div>';
            });
    }

    // --- Main: Load both sources and show combined UI ---

    Promise.all([
        fetch(BASE + '/api/tours').then(function(r) { return r.json(); }),
        fetch(BASE + '/api/groups').then(function(r) { return r.json(); })
    ]).then(function(results) {
        var tours = results[0];
        var groups = results[1];

        listEl.innerHTML = '';

        // Section: Tours
        var tourHeader = document.createElement('div');
        tourHeader.style.cssText = 'font-weight:700;font-size:0.85rem;color:#64748b;text-transform:uppercase;margin-bottom:8px;';
        tourHeader.textContent = 'Tours';
        listEl.appendChild(tourHeader);
        showTourMode(tours);

        // Section: CSV groups
        if (groups.length) {
            var csvHeader = document.createElement('div');
            csvHeader.style.cssText = 'font-weight:700;font-size:0.85rem;color:#64748b;text-transform:uppercase;margin:12px 0 8px;';
            csvHeader.textContent = 'Grupos CSV';
            listEl.appendChild(csvHeader);
            showGroupSelector(groups);
        }
    }).catch(function(err) {
        listEl.innerHTML = '<div style="color:#fca5a5;">Error: ' + err.message + '</div>';
    });
})();
