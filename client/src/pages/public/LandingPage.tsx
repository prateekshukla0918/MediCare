import { Link, useNavigate } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, CalendarDays, Check, FileText, Search, Video } from 'lucide-react';
import virtualVisit from '../../assets/virtual-visit.jpg';

const specialties = ['General Medicine', 'Cardiology', 'Dermatology', 'Pediatrics'];
const steps = [
  { title: 'Choose a doctor', detail: 'Browse specialties, review profiles and find a doctor who fits your needs.', icon: Search },
  { title: 'Book a time', detail: 'Choose an available appointment and tell your doctor what you’d like to discuss.', icon: CalendarDays },
  { title: 'Join your visit', detail: 'Open the consultation from your appointments and join from your browser.', icon: Video },
];

export function LandingPage() {
  const navigate = useNavigate();
  return (
    <div className="landing">
      <section className="section-container landing-hero" aria-labelledby="home-title">
        <div className="landing-copy">
          <p className="eyebrow"><span /> Virtual care</p>
          <h1 id="home-title">A doctor’s visit,<br className="hero-break" /> wherever you are.</h1>
          <p className="landing-lead">Book a video consultation and keep your appointments, prescriptions and medical records in one place.</p>
          <form className="landing-search" role="search" onSubmit={(event) => {
            event.preventDefault();
            const search = new FormData(event.currentTarget).get('search')?.toString().trim();
            navigate(search ? `/doctors?${new URLSearchParams({ search })}` : '/doctors');
          }}>
            <div><Search size={20} aria-hidden /><input aria-label="Doctor name or specialty" name="search" placeholder="Name or specialty" /></div>
            <button className="btn btn-primary" type="submit">Find a doctor <ArrowRight size={17} aria-hidden /></button>
          </form>
          <nav className="specialty-links" aria-label="Popular specialties">
            {specialties.map((specialty) => <Link key={specialty} to={`/doctors?${new URLSearchParams({ specialization: specialty })}`}>{specialty}</Link>)}
          </nav>
        </div>
        <div className="landing-photo">
          <img src={virtualVisit} width="1120" height="840" fetchPriority="high" alt="A clinician speaking with a patient over a laptop" />
          <div className="photo-caption"><Video size={20} aria-hidden /><span><strong>Browser-based visits</strong><small>Join from your appointment</small></span></div>
        </div>
      </section>
      <section className="landing-capabilities" aria-label="Visit features">
        <div className="section-container">
          <span><Check size={16} aria-hidden /> Doctor profiles and availability</span>
          <span><Video size={17} aria-hidden /> Video and visit chat</span>
          <span><FileText size={17} aria-hidden /> Records and prescriptions</span>
        </div>
      </section>
      <section className="section-container landing-steps">
        <div className="landing-section-heading">
          <h2>From booking to follow-up</h2>
          <Link className="text-link" to="/how-it-works">How it works <ArrowDownRight size={16} aria-hidden /></Link>
        </div>
        <div className="step-grid">
          {steps.map(({ title, detail, icon: Icon }) => <article key={title}><Icon size={22} aria-hidden /><h3>{title}</h3><p>{detail}</p></article>)}
        </div>
      </section>
    </div>
  );
}
