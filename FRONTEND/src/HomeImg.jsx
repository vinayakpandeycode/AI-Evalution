import { useState, useEffect } from "react";
import "./HomeImg.css"; 
import image1 from "./assets/hom.png"; 
import image2 from "./assets/hom1.png";

const IMAGES = [image1, image2];

const HomeImg = () => {
  const [currentImage, setCurrentImage] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentImage((prev) => (prev + 1) % IMAGES.length);
    }, 3000);
    
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="slider">
      {IMAGES.map((img, index) => (
        <img 
          key={index} 
          src={img} 
          alt={`slide-${index}`} 
          className={`slider-image ${index === currentImage ? "active" : ""}`} 
        />
      ))}
    </div>
  );
};

export default HomeImg;
