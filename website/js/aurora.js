/* =====================================================================
   aurora.js — the micro-interactions, and nothing else
   ---------------------------------------------------------------------
   Three small things the specification asks for by name: "subtle
   entrance animations", a navigation that reacts to scrolling, and
   "polished micro-interactions ... without making the interface
   distracting".

   THE ONE RULE THIS FILE FOLLOWS

   Nothing here may be required for the page to be readable. The page
   is complete and visible with this file deleted; every line below
   only adds motion to something that is already there.

   That is not a style preference. The first version of this design
   hid every revealed element in CSS and relied on a script to show
   them — and before the script existed, the page was a navigation bar
   above a blank white screen. Which is also exactly what a reader gets
   when a script is blocked, slow, or broken by a later change. So the
   hiding rule is now gated on a class THIS FILE adds, as its first
   statement, and the failure mode is a page without animation rather
   than a page without content.
===================================================================== */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduced = window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Everything below is motion. A reader who has asked for less of it
     gets a finished, still page — which is the same page, just
     already arrived. */
  if (reduced) return;

  /* THE FIRST STATEMENT, before anything can paint: only now may the
     stylesheet hide the things this file is about to reveal. */
  root.classList.add('aur-js');

  /* -------------------------------------------------------------------
     ENTRANCE: a short rise and fade, once, staggered across a row.
     ---------------------------------------------------------------------
     Once, deliberately. Elements that re-animate every time they come
     back into view turn a page into something that will not sit still,
     which is the opposite of what was asked for.
  ------------------------------------------------------------------- */
  function revealAll(items) {
    for (var i = 0; i < items.length; i++) items[i].classList.add('is-in');
  }

  var items = document.querySelectorAll('.aur-reveal');

  if (!('IntersectionObserver' in window)) {
    /* An older browser gets the finished page immediately. */
    revealAll(items);
  } else {
    var observer = new IntersectionObserver(function (entries) {
      /* Sorted by position so a row of four cards staggers left to
         right, rather than in whatever order the observer happens to
         report them — which looks like a glitch rather than a
         sequence. */
      var showing = [];
      entries.forEach(function (entry) {
        if (entry.isIntersecting) showing.push(entry.target);
      });
      showing.sort(function (a, b) {
        var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return (ra.top - rb.top) || (ra.left - rb.left);
      });
      showing.forEach(function (el, i) {
        /* 90ms apart, capped: a long row must not end up with the last
           card arriving a second after the first. */
        var delay = Math.min(i, 5) * 90;
        setTimeout(function () { el.classList.add('is-in'); }, delay);
        observer.unobserve(el);
      });
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.08 });

    for (var j = 0; j < items.length; j++) observer.observe(items[j]);

    /* Anything already on screen when the page loads should not wait
       for a scroll that may never come. */
    requestAnimationFrame(function () {
      for (var k = 0; k < items.length; k++) {
        var r = items[k].getBoundingClientRect();
        if (r.top < window.innerHeight * 0.92) {
          items[k].classList.add('is-in');
          observer.unobserve(items[k]);
        }
      }
    });
  }

  /* -------------------------------------------------------------------
     THE NAVIGATION, AS THE PAGE MOVES UNDER IT
     ---------------------------------------------------------------------
     It tucks up slightly once the reader has left the top, which gives
     back a few pixels of screen and tells them they have moved.
     Read inside requestAnimationFrame so a fast scroll cannot force a
     layout calculation on every event.
  ------------------------------------------------------------------- */
  var nav = document.querySelector('.nav');
  if (nav) {
    var ticking = false;
    var onScroll = function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        nav.style.top = window.scrollY > 24 ? '8px' : '';
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* -------------------------------------------------------------------
     THE GLASS CARDS CATCH THE LIGHT WHERE THE POINTER IS
     ---------------------------------------------------------------------
     A real curved surface reflects differently depending on where you
     stand. The pointer's position is written to the card as two
     custom properties and the stylesheet does the rest, so this file
     never touches a style that affects layout.

     Only on devices with a real pointer: on a touchscreen this would
     fire on every tap and move the highlight to wherever a finger last
     landed, which reads as a fault.
  ------------------------------------------------------------------- */
  if (window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    var cards = document.querySelectorAll('.aur-card');
    for (var c = 0; c < cards.length; c++) {
      (function (card) {
        card.addEventListener('pointermove', function (e) {
          var r = card.getBoundingClientRect();
          card.style.setProperty('--aur-px', ((e.clientX - r.left) / r.width * 100).toFixed(1) + '%');
          card.style.setProperty('--aur-py', ((e.clientY - r.top) / r.height * 100).toFixed(1) + '%');
        });
        card.addEventListener('pointerleave', function () {
          card.style.removeProperty('--aur-px');
          card.style.removeProperty('--aur-py');
        });
      }(cards[c]));
    }
  }
}());
