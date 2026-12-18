/* Calling codes derived from Google's libphonenumber metadata (Apache-2.0).
   https://github.com/google/libphonenumber — see libphonenumber-LICENSE.txt. */
(() => {
  'use strict';
  const DIAL = {"AC":"+247","AD":"+376","AE":"+971","AF":"+93","AG":"+1","AI":"+1","AL":"+355","AM":"+374","AO":"+244","AR":"+54","AS":"+1","AT":"+43","AU":"+61","AW":"+297","AX":"+358","AZ":"+994","BA":"+387","BB":"+1","BD":"+880","BE":"+32","BF":"+226","BG":"+359","BH":"+973","BI":"+257","BJ":"+229","BL":"+590","BM":"+1","BN":"+673","BO":"+591","BQ":"+599","BR":"+55","BS":"+1","BT":"+975","BW":"+267","BY":"+375","BZ":"+501","CA":"+1","CC":"+61","CD":"+243","CF":"+236","CG":"+242","CH":"+41","CI":"+225","CK":"+682","CL":"+56","CM":"+237","CN":"+86","CO":"+57","CR":"+506","CU":"+53","CV":"+238","CW":"+599","CX":"+61","CY":"+357","CZ":"+420","DE":"+49","DJ":"+253","DK":"+45","DM":"+1","DO":"+1","DZ":"+213","EC":"+593","EE":"+372","EG":"+20","EH":"+212","ER":"+291","ES":"+34","ET":"+251","FI":"+358","FJ":"+679","FK":"+500","FM":"+691","FO":"+298","FR":"+33","GA":"+241","GB":"+44","GD":"+1","GE":"+995","GF":"+594","GG":"+44","GH":"+233","GI":"+350","GL":"+299","GM":"+220","GN":"+224","GP":"+590","GQ":"+240","GR":"+30","GT":"+502","GU":"+1","GW":"+245","GY":"+592","HK":"+852","HN":"+504","HR":"+385","HT":"+509","HU":"+36","ID":"+62","IE":"+353","IL":"+972","IM":"+44","IN":"+91","IO":"+246","IQ":"+964","IR":"+98","IS":"+354","IT":"+39","JE":"+44","JM":"+1","JO":"+962","JP":"+81","KE":"+254","KG":"+996","KH":"+855","KI":"+686","KM":"+269","KN":"+1","KP":"+850","KR":"+82","KW":"+965","KY":"+1","KZ":"+7","LA":"+856","LB":"+961","LC":"+1","LI":"+423","LK":"+94","LR":"+231","LS":"+266","LT":"+370","LU":"+352","LV":"+371","LY":"+218","MA":"+212","MC":"+377","MD":"+373","ME":"+382","MF":"+590","MG":"+261","MH":"+692","MK":"+389","ML":"+223","MM":"+95","MN":"+976","MO":"+853","MP":"+1","MQ":"+596","MR":"+222","MS":"+1","MT":"+356","MU":"+230","MV":"+960","MW":"+265","MX":"+52","MY":"+60","MZ":"+258","NA":"+264","NC":"+687","NE":"+227","NF":"+672","NG":"+234","NI":"+505","NL":"+31","NO":"+47","NP":"+977","NR":"+674","NU":"+683","NZ":"+64","OM":"+968","PA":"+507","PE":"+51","PF":"+689","PG":"+675","PH":"+63","PK":"+92","PL":"+48","PM":"+508","PR":"+1","PS":"+970","PT":"+351","PW":"+680","PY":"+595","QA":"+974","RE":"+262","RO":"+40","RS":"+381","RU":"+7","RW":"+250","SA":"+966","SB":"+677","SC":"+248","SD":"+249","SE":"+46","SG":"+65","SH":"+290","SI":"+386","SJ":"+47","SK":"+421","SL":"+232","SM":"+378","SN":"+221","SO":"+252","SR":"+597","SS":"+211","ST":"+239","SV":"+503","SX":"+1","SY":"+963","SZ":"+268","TA":"+290","TC":"+1","TD":"+235","TG":"+228","TH":"+66","TJ":"+992","TK":"+690","TL":"+670","TM":"+993","TN":"+216","TO":"+676","TR":"+90","TT":"+1","TV":"+688","TW":"+886","TZ":"+255","UA":"+380","UG":"+256","US":"+1","UY":"+598","UZ":"+998","VA":"+39","VC":"+1","VE":"+58","VG":"+1","VI":"+1","VN":"+84","VU":"+678","WF":"+681","WS":"+685","XK":"+383","YE":"+967","YT":"+262","ZA":"+27","ZM":"+260","ZW":"+263"};
  const LOCAL = new Set('AO BO DZ GH ID IL IT KE KH KM LK MY NA PS TN UZ VN ZW'.split(' '));
  const normal = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const aliases = {usa:'US','united states of america':'US',uk:'GB','great britain':'GB',england:'GB',russia:'RU','russian federation':'RU',turkey:'TR',turkiye:'TR','ivory coast':'CI','cote d ivoire':'CI','south korea':'KR','north korea':'KP','czech republic':'CZ','republic of moldova':'MD',vietnam:'VN','viet nam':'VN','hong kong':'HK','macau':'MO','macao':'MO',laos:'LA','sri lanka':'LK',palestine:'PS','state of palestine':'PS',taiwan:'TW','reunion':'RE','cape verde':'CV','dr congo':'CD','democratic republic of congo':'CD','congo kinshasa':'CD','congo brazzaville':'CG',syria:'SY',iran:'IR',tanzania:'TZ',bolivia:'BO',venezuela:'VE'};
  try {
    const names = new Intl.DisplayNames(['en'], {type:'region'});
    for (const iso of Object.keys(DIAL)) aliases[normal(names.of(iso))] = iso;
  } catch (_) { /* The common aliases below also support older browsers. */ }
  Object.assign(aliases,{myanmar:'MM',burma:'MM',algeria:'DZ',angola:'AO',bolivia:'BO',cambodia:'KH',comoros:'KM',ghana:'GH',indonesia:'ID',israel:'IL',italy:'IT',kenya:'KE',malaysia:'MY',namibia:'NA',palestine:'PS','sri lanka':'LK',tunisia:'TN',uzbekistan:'UZ',vietnam:'VN',zimbabwe:'ZW'});
  const names = Object.keys(aliases).sort((a,b) => b.length-a.length);
  const cache = new Map();
  function identify(value) {
    const raw = String(value || '').trim(), iso = raw.toUpperCase();
    if (Object.hasOwn(DIAL,iso)) return iso;
    const key = normal(raw);
    if (Object.hasOwn(aliases,key)) return aliases[key];
    for (const name of names) if (key.startsWith(name + ' ')) return aliases[name];
    if (/^\+?\d{1,3}$/.test(raw)) {
      const dial = '+' + raw.replace(/\D/g,''), matches = Object.keys(DIAL).filter((x) => DIAL[x] === dial);
      if (matches.length === 1) return matches[0];
    }
    return '';
  }
  function country(value, rangeName='') {
    const key = String(value || '') + '\n' + String(rangeName || '');
    if (cache.has(key)) return cache.get(key);
    const iso = identify(value) || identify(rangeName);
    const dial = iso ? DIAL[iso] : '';
    const src = iso ? (LOCAL.has(iso) ? '/assets/flags/' + iso.toLowerCase() + '.png' : 'https://flagcdn.com/w40/' + iso.toLowerCase() + '.png') : '';
    const flag = src ? '<img class="country-flag" src="' + src + '" width="24" height="18" alt="' + iso + '" loading="lazy" referrerpolicy="no-referrer">' : '';
    const result = Object.freeze({iso,dial,flag});
    if (cache.size > 1000) cache.clear();
    cache.set(key,result); return result;
  }
  window.AlphaCountries = Object.freeze({country});
})();
