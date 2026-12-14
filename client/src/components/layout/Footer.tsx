import { Link } from 'react-router-dom';
import { Brand } from './Navbar';

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="section-container footer-inner">
        <Brand />
        <p>For scheduled virtual care. For an emergency, contact your local emergency service.</p>
        <nav aria-label="Footer">
          <Link to="/doctors">Find a doctor</Link>
          <Link to="/how-it-works">How it works</Link>
          <Link to="/about">About</Link>
        </nav>
      </div>
    </footer>
  );
}
