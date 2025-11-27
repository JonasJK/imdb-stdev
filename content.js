(function() {
'use strict';

const CACHE_DURATION = 7 * 24 * 60 * 60 * 1000;
const CACHE_KEY_PREFIX = 'imdb_stdev_';

function getTitleId(element = null) {
  if (element) {
    const href = element.href || element.getAttribute('href');
    if (href) {
      const match = href.match(/\/title\/(tt\d+)/);
      if (match) return match[1];
    }
  }
  const match = window.location.pathname.match(/title\/(tt\d+)/);
  return match ? match[1] : null;
}

function calculateStandardDeviation(distribution) {
  let totalVotes = 0, sum = 0, sumSquares = 0;
  for (let rating = 1; rating <= 10; rating++) {
    const count = distribution[rating] || 0;
    totalVotes += count;
    sum += rating * count;
    sumSquares += rating * rating * count;
  }
  if (totalVotes === 0) return 0;
  const mean = sum / totalVotes;
  const variance = (sumSquares / totalVotes) - (mean * mean);
  return Math.sqrt(variance);
}

async function fetchRatingDistribution(titleId) {
  const langMatch = window.location.pathname.match(/^\/([a-z]{2})\//);
  const langPrefix = langMatch ? `/${langMatch[1]}` : '';
  const ratingsUrl = `https://www.imdb.com${langPrefix}/title/${titleId}/ratings/`;
  try {
    const response = await fetch(ratingsUrl);
    const html = await response.text();
    const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
    if (!nextDataMatch) return null;
    let jsonData;
    try {
      jsonData = JSON.parse(nextDataMatch[1]);
    } catch (e) {
      return null;
    }
    const histogram = jsonData?.props?.pageProps?.contentData?.histogramData?.histogramValues;
    if (!histogram || !Array.isArray(histogram)) return null;
    const distribution = {};
    histogram.forEach(item => {
      if (item.rating >= 1 && item.rating <= 10) {
        distribution[item.rating] = item.voteCount;
      }
    });
    if (Object.keys(distribution).length === 0) return null;
    const stdev = parseFloat(calculateStandardDeviation(distribution).toFixed(2));
    if (stdev === 0 || isNaN(stdev)) return null;
    return stdev;
  } catch (error) {
    return null;
  }
}

function getChartCache(chartPath) {
  try {
    const key = CACHE_KEY_PREFIX + 'chart_' + chartPath.replace(/\//g, '_');
    const cached = (typeof localStorage !== 'undefined' ? localStorage : globalThis.localStorage).getItem(key);
    if (!cached) return null;
    const data = JSON.parse(cached);
    if (Date.now() - data.timestamp > CACHE_DURATION) {
      (typeof localStorage !== 'undefined' ? localStorage : globalThis.localStorage).removeItem(key);
      return null;
    }
    return data.stdevs;
  } catch (e) {
    return null;
  }
}

function cacheChart(chartPath, stdevs) {
  try {
    const key = CACHE_KEY_PREFIX + 'chart_' + chartPath.replace(/\//g, '_');
    const data = { timestamp: Date.now(), stdevs };
    (typeof localStorage !== 'undefined' ? localStorage : globalThis.localStorage).setItem(key, JSON.stringify(data));
  } catch (e) {}
}

function findReviewCountElement(container = document) {
  const candidates = [];
  const allSpans = container.querySelectorAll('span, div');
  for (const el of allSpans) {
    const text = el.textContent.trim();
    if (text.match(/^\d+\.?\d*[KM]$/i) || text.match(/^\(?\d+\.?\d*[KM]\)?$/i)) {
      const hasRating = el.closest('[data-testid*="rating"], [class*="rating"], [class*="Rating"]');
      if (hasRating && !el.querySelector('.imdb-stdev-display, .imdb-stdev-loading')) {
        candidates.push(el);
      }
    }
  }
  return candidates[0] || null;
}

function displayStandardDeviation(stdev, targetElement = null) {
  const reviewCountElement = targetElement ? findReviewCountElement(targetElement) : findReviewCountElement();
  if (!reviewCountElement || reviewCountElement.querySelector('.imdb-stdev-display')) return;
  const stdevElement = document.createElement('span');
  stdevElement.className = 'imdb-stdev-display';
  stdevElement.style.cssText = 'margin-left:8px;color:#666;font-weight:normal';
  stdevElement.textContent = `σ=${stdev.toFixed(2)}`;
  stdevElement.title = 'Standard Deviation of Ratings';
  reviewCountElement.appendChild(stdevElement);
}

function createLoadingIndicator() {
  const el = document.createElement('span');
  el.className = 'imdb-stdev-loading';
  el.style.cssText = 'margin-left:8px;color:#999;font-weight:normal;display:inline-block;min-width:3.5ch';
  el.textContent = 'σ=⋯';
  el.title = 'Loading...';
  return el;
}

function updateLoadingIndicator(el, stdev) {
  el.className = 'imdb-stdev-display';
  el.style.color = '#666';
  el.textContent = `σ=${stdev.toFixed(2)}`;
  el.title = 'Standard Deviation of Ratings';
}

async function processListItem(listItem, index, cachedStdevs) {
  if (listItem.querySelector('.imdb-stdev-display, .imdb-stdev-loading')) return null;
  const titleLink = listItem.querySelector('a[href*="/title/"]');
  if (!titleLink) return null;
  const titleId = getTitleId(titleLink);
  if (!titleId) return null;
  const ratingCountSpan = findReviewCountElement(listItem);
  if (!ratingCountSpan) return null;
  const loadingElement = createLoadingIndicator();
  ratingCountSpan.parentElement.insertBefore(loadingElement, ratingCountSpan.nextSibling);
  if (cachedStdevs && cachedStdevs[index] !== undefined && cachedStdevs[index] !== null && cachedStdevs[index] !== 0) {
    updateLoadingIndicator(loadingElement, cachedStdevs[index]);
    return cachedStdevs[index];
  }
  try {
    const stdev = await fetchRatingDistribution(titleId);
    if (stdev === null) {
      loadingElement.remove();
      return null;
    }
    updateLoadingIndicator(loadingElement, stdev);
    return stdev;
  } catch (error) {
    loadingElement.remove();
    return null;
  }
}

let isProcessingList = false;

async function initListPage() {
  if (isProcessingList) return;
  isProcessingList = true;
  let listItems = [];
  const possibleLists = document.querySelectorAll('ul, ol, div[role="list"]');
  for (const list of possibleLists) {
    const items = list.querySelectorAll('li, [role="listitem"], div[class*="list"] > div');
    const validItems = Array.from(items).filter(item => item.querySelector('a[href*="/title/"]'));
    if (validItems.length > listItems.length) {
      listItems = validItems;
    }
  }
  if (listItems.length === 0) {
    isProcessingList = false;
    return;
  }
  const chartPath = window.location.pathname;
  let cachedChart = getChartCache(chartPath);
  const stdevResults = cachedChart ? [...cachedChart] : [];
  for (let i = 0; i < listItems.length; i++) {
    if (listItems[i].querySelector('.imdb-stdev-display, .imdb-stdev-loading')) continue;
    const stdev = await processListItem(listItems[i], i, cachedChart);
    if (i >= stdevResults.length) {
      stdevResults.push((stdev !== null && stdev !== 0) ? parseFloat(stdev.toFixed(2)) : null);
    }
  }
  cacheChart(chartPath, stdevResults);
  isProcessingList = false;
}

let initializedTitleId = null;

async function init() {
  if (window.location.pathname.includes('/chart/')) return initListPage();
  const titleId = getTitleId();
  if (!titleId || initializedTitleId === titleId || document.querySelector('.imdb-stdev-display')) {
    if (titleId === initializedTitleId) initializedTitleId = titleId;
    return;
  }
  initializedTitleId = titleId;
  const reviewCountElement = findReviewCountElement();
  let loadingElement = null;
  if (reviewCountElement && !reviewCountElement.querySelector('.imdb-stdev-loading, .imdb-stdev-display')) {
    loadingElement = createLoadingIndicator();
    reviewCountElement.appendChild(loadingElement);
  }
  try {
    const stdev = await fetchRatingDistribution(titleId);
    if (stdev === null) {
      if (loadingElement) loadingElement.remove();
      initializedTitleId = null;
      return;
    }
    if (loadingElement) {
      updateLoadingIndicator(loadingElement, stdev);
    } else {
      displayStandardDeviation(stdev);
    }
  } catch (error) {
    initializedTitleId = null;
    if (loadingElement) loadingElement.remove();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

let observerTimeout = null;
const observer = new MutationObserver(() => {
  clearTimeout(observerTimeout);
  observerTimeout = setTimeout(() => {
    if (window.location.pathname.includes('/chart/')) {
      initListPage();
    } else {
      const hasRating = document.querySelector('[data-testid*="rating"], [class*="rating"], [class*="Rating"]');
      const hasStdev = document.querySelector('.imdb-stdev-display');
      if (hasRating && !hasStdev) {
        const currentTitleId = getTitleId();
        if (currentTitleId && currentTitleId !== initializedTitleId) {
          initializedTitleId = null;
          init();
        }
      }
    }
  }, 500);
});

observer.observe(document.body, { childList: true, subtree: true });

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { calculateStandardDeviation, getTitleId };
}

})();
